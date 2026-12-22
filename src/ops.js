'use strict';
// Fachlogik: Kunden, Belege, Automatisierungen. Alle Funktionen laufen in einer Transaktion (c).
const { FLOWS } = require('./catalog');
const { queueMail } = require('./mail');
const push = require('./push');

// erst beim Aufruf laden: mahnung.js baut selbst auf dieser Datei auf
const mahnung = () => require('./mahnung');
const regal = () => require('./regal');

class UserError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const DAY = 864e5;
// Kaufmännisch auf Cent runden. Gerechnet wird in ganzen Zahlen, sonst wird aus 14,50 € × 7 % = 1,015 € durch Gleitkomma 1,01 €.
const half = n => Math.sign(n) * Math.round(Math.abs(n));
const cent = n => half(Number(((Number(n) || 0) * 100).toPrecision(14)));
const r2 = n => cent(n) / 100;
const mul = (qty, price) => half(cent(qty) * cent(price) / 100) / 100;
const vatOf = (net, rate) => half(cent(net) * cent(rate) / 10000) / 100;
const eur = n => (Number(n) || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fmtD = d => new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });
const PREFIX = { Angebot: 'AN', Auftrag: 'AB', Rechnung: 'RE', Storno: 'ST' };

async function flowOn(c, companyId, flowId) {
  const r = await c.query('SELECT enabled FROM flow_settings WHERE company_id=$1 AND flow_id=$2', [companyId, flowId]);
  return r.rows.length ? r.rows[0].enabled : true;
}

async function log(c, ctx, flow, text, human = false) {
  await c.query('INSERT INTO activity_log(company_id, flow, text, human, user_id) VALUES ($1,$2,$3,$4,$5)',
    [ctx.company.id, flow, text, human, human && ctx.user ? ctx.user.id : null]);
}

async function audit(c, ctx, action) {
  await c.query('INSERT INTO audit_log(company_id, user_id, user_label, action, ip) VALUES ($1,$2,$3,$4,$5)',
    [ctx.company ? ctx.company.id : null, ctx.user ? ctx.user.id : null,
      ctx.user ? (ctx.user.name || ctx.user.email) : (ctx.label || 'System'), action, ctx.ip || null]);
}

// Fortlaufende Nummern ohne Lücken und ohne Doppelte (Zeilensperre in counters).
async function nextNo(c, companyId, kind, when = new Date()) {
  if (kind === 'K') {
    const r = await c.query(
      `INSERT INTO counters(company_id, kind, year, value) VALUES ($1,'K',0,1001)
       ON CONFLICT (company_id, kind, year) DO UPDATE SET value = counters.value + 1 RETURNING value`, [companyId]);
    return 'K-' + r.rows[0].value;
  }
  const y = when.getFullYear();
  const r = await c.query(
    `INSERT INTO counters(company_id, kind, year, value) VALUES ($1,$2,$3,1)
     ON CONFLICT (company_id, kind, year) DO UPDATE SET value = counters.value + 1 RETURNING value`, [companyId, kind, y]);
  return `${kind}-${y}-${String(r.rows[0].value).padStart(3, '0')}`;
}

const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);

function cleanCustomer(f) {
  const out = {
    name: str(f.name, 200), contact: str(f.contact, 200), email: str(f.email, 200).toLowerCase(),
    phone: str(f.phone, 60), street: str(f.street, 200), zip: str(f.zip, 12), city: str(f.city, 120),
    source: str(f.source, 40) || 'Telefon', note: str(f.note, 2000), consent: !!f.consent,
  };
  if (!out.name) throw new UserError('Bitte einen Namen eingeben.');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new UserError('Die E-Mail-Adresse sieht nicht richtig aus.');
  // Eigenes Zahlungsziel nur anfassen, wenn das Formular es mitschickt
  if (f.pay_days !== undefined) {
    out.pay_days = f.pay_days === null || f.pay_days === '' ? null : Number(f.pay_days);
    if (out.pay_days !== null && !(Number.isInteger(out.pay_days) && out.pay_days >= 0 && out.pay_days <= 180)) throw new UserError('Das Zahlungsziel muss zwischen 0 und 180 Tagen liegen.');
  }
  return out;
}

async function getCustomer(c, companyId, id) {
  const r = await c.query('SELECT * FROM customers WHERE id=$1 AND company_id=$2', [id, companyId]);
  if (!r.rows.length) throw new UserError('Kunde nicht gefunden.', 404);
  return r.rows[0];
}
async function getDoc(c, companyId, id, lock = false) {
  const r = await c.query(`SELECT * FROM documents WHERE id=$1 AND company_id=$2${lock ? ' FOR UPDATE' : ''}`, [id, companyId]);
  if (!r.rows.length) throw new UserError('Beleg nicht gefunden.', 404);
  return r.rows[0];
}

async function setStage(c, customer, stage) {
  const order = ['Lead', 'Angebot', 'Auftrag', 'Kunde'];
  if (order.indexOf(stage) <= order.indexOf(customer.stage)) return;
  await c.query('UPDATE customers SET stage=$1, updated_at=now() WHERE id=$2', [stage, customer.id]);
  customer.stage = stage;
}

// ---------- Kunden ----------
async function createCustomer(c, ctx, f, { serviceId = null, viaWebsite = false, at = null } = {}) {
  const d = cleanCustomer(f);
  const no = await nextNo(c, ctx.company.id, 'K');
  const r = await c.query(
    `INSERT INTO customers(company_id, no, name, contact, email, phone, street, zip, city, source, consent, consent_at, note, created_by, created_at, updated_at, pay_days)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $11 THEN COALESCE($14, now()) END,$12,$13,COALESCE($14, now()),COALESCE($14, now()),$15) RETURNING *`,
    [ctx.company.id, no, d.name, d.contact, d.email, d.phone, d.street, d.zip, d.city, d.source, d.consent, d.note, ctx.user ? ctx.user.id : null, at, d.pay_days ?? null]);
  const cu = r.rows[0];
  await audit(c, ctx, `Kunde ${cu.no} angelegt${cu.consent ? ' (mit Einwilligung)' : ''}${viaWebsite ? ` über ${viaWebsite === true ? 'das Website-Formular' : viaWebsite}` : ''}`);

  if (await flowOn(c, ctx.company.id, 1)) {
    let mailNote = '';
    if (cu.email && !ctx.silent) {
      const m = await queueMail(c, ctx.company, {
        to: cu.email, customerId: cu.id, flow: 1,
        subject: `Ihre Anfrage bei ${ctx.company.name}`,
        body: `Guten Tag${cu.contact ? ' ' + cu.contact : ''},\n\nvielen Dank für Ihre Anfrage. Wir haben sie unter der Nummer ${cu.no} erfasst und melden uns kurzfristig bei Ihnen.`,
      });
      if (m) mailNote = m.status === 'wartet' ? `, Eingangsbestätigung an ${cu.email} geht raus` : `, Eingangsbestätigung an ${cu.email} liegt im Postausgang`;
    }
    await log(c, ctx, 1, `Neue Anfrage von ${cu.name} (${cu.source}): ${cu.no} angelegt${mailNote}`);
  }
  let draft = null;
  if (serviceId && await flowOn(c, ctx.company.id, 2)) {
    const s = await c.query('SELECT * FROM services WHERE id=$1 AND company_id=$2', [serviceId, ctx.company.id]);
    if (s.rows.length) {
      draft = await createDoc(c, ctx, 'Angebot', cu, { service: s.rows[0].name, unit: s.rows[0].unit, qty: 1, price: s.rows[0].price, status: 'Entwurf', at });
      await log(c, ctx, 2, `Angebotsentwurf ${draft.no} über ${eur(draft.gross)} für ${cu.name} vorbereitet, wartet auf Freigabe`);
    }
  }
  return { customer: cu, draft };
}

async function updateCustomer(c, ctx, id, f) {
  const cu = await getCustomer(c, ctx.company.id, id);
  if (cu.anonymized) throw new UserError('Dieser Kunde wurde anonymisiert und kann nicht mehr bearbeitet werden.');
  const d = cleanCustomer(f);
  const consentAt = d.consent ? (cu.consent ? cu.consent_at : new Date()) : null;
  await c.query(
    `UPDATE customers SET name=$3, contact=$4, email=$5, phone=$6, street=$7, zip=$8, city=$9, source=$10, consent=$11, consent_at=$12, note=$13, pay_days=$14, updated_at=now()
      WHERE id=$1 AND company_id=$2`,
    [id, ctx.company.id, d.name, d.contact, d.email, d.phone, d.street, d.zip, d.city, d.source, d.consent, consentAt, d.note, d.pay_days === undefined ? cu.pay_days : d.pay_days]);
  const changes = Object.keys(d).filter(k => String(d[k]) !== String(cu[k])).join(', ');
  await audit(c, ctx, `Kunde ${cu.no} geändert${changes ? ': ' + changes : ''}`);
}

// Art. 17 DSGVO: ohne Belege vollständig löschen, mit Belegen (Aufbewahrungspflicht) Kontaktdaten entfernen.
async function eraseCustomer(c, ctx, id) {
  const cu = await getCustomer(c, ctx.company.id, id);
  const lease = (await c.query(`SELECT r.no FROM rentals r JOIN rental_spaces s ON s.rental_id=r.id WHERE r.customer_id=$1 AND (s.end_date IS NULL OR s.end_date >= $2::date) LIMIT 1`, [id, regal().today()])).rows[0];
  if (lease) throw new UserError(`${cu.name} mietet noch Regalplätze (${lease.no}). Bitte zuerst die Miete beenden.`, 409);
  await c.query('DELETE FROM portal_users WHERE customer_id=$1', [cu.id]); // Zugänge zum Kundenportal samt Sitzungen
  const n = (await c.query('SELECT count(*)::int AS n FROM documents WHERE customer_id=$1', [id])).rows[0].n;
  if (n === 0) {
    await c.query('DELETE FROM outbox WHERE customer_id=$1', [id]);
    await c.query('DELETE FROM customers WHERE id=$1', [id]);
    await audit(c, ctx, `Kunde ${cu.no} vollständig gelöscht (Art. 17 DSGVO)`);
    return { mode: 'deleted' };
  }
  await c.query(
    `UPDATE customers SET contact='', email='', phone='', note='', consent=false, consent_at=NULL, anonymized=true, updated_at=now() WHERE id=$1`, [id]);
  // Unterschriften und Fotos zu Kunde und Lieferungen gehören nicht zu den aufbewahrungspflichtigen Belegen
  await c.query('DELETE FROM signatures WHERE delivery_note_id IN (SELECT dn.id FROM delivery_notes dn JOIN documents d ON d.id=dn.order_id WHERE d.customer_id=$1)', [id]);
  await c.query('DELETE FROM photos WHERE customer_id=$1 OR delivery_note_id IN (SELECT dn.id FROM delivery_notes dn JOIN documents d ON d.id=dn.order_id WHERE d.customer_id=$1)', [id]);
  await c.query(`UPDATE outbox SET to_addr='(entfernt)', body='(entfernt nach Art. 17 DSGVO)' WHERE customer_id=$1`, [id]);
  // Namen und Bemerkungen aus der Zustellung stehen auch in älteren Aktivitätstexten
  const dns = (await c.query('SELECT dn.id, dn.received_by, dn.deviation_note FROM delivery_notes dn JOIN documents d ON d.id=dn.order_id WHERE d.customer_id=$1', [id])).rows;
  await c.query(`UPDATE documents SET dun_hold_note='' WHERE customer_id=$1`, [id]);
  await c.query('DELETE FROM delivery_prefs WHERE customer_id=$1', [id]);
  await c.query(`UPDATE tour_orders SET failed_note='(entfernt)' WHERE failed_note<>'' AND order_id IN (SELECT id FROM documents WHERE customer_id=$1)`, [id]);
  await c.query(`UPDATE rentals SET goods='', note='' WHERE customer_id=$1`, [id]);
  const words = [cu.contact, cu.email, cu.phone, ...dns.map(x => x.received_by)].filter(w => w && w.length > 2 && w !== '(entfernt)');
  for (const w of new Set(words)) {
    await c.query(`UPDATE activity_log SET text=replace(text, $2, '(entfernt)') WHERE company_id=$1 AND strpos(text, $2) > 0 AND (strpos(text, $3) > 0 OR EXISTS (
      SELECT 1 FROM documents d LEFT JOIN delivery_notes dn ON dn.order_id=d.id WHERE d.customer_id=$4 AND (strpos(text, d.no) > 0 OR strpos(text, dn.no) > 0)))`, [ctx.company.id, w, cu.no, id]);
  }
  await c.query(`UPDATE delivery_notes SET received_by=CASE WHEN received_by='' THEN '' ELSE '(entfernt)' END, deviation_note=CASE WHEN deviation_note='' THEN '' ELSE '(entfernt)' END WHERE id = ANY($1::uuid[])`, [dns.map(x => x.id)]);
  await audit(c, ctx, `Kunde ${cu.no}: Kontaktdaten gelöscht, Name und Belege bleiben wegen Aufbewahrungspflicht (Art. 17 Abs. 3 DSGVO, § 147 AO)`);
  return { mode: 'restricted' };
}

// ---------- Belege ----------
const linesOf = async (c, docId) => (await c.query('SELECT * FROM document_lines WHERE document_id=$1 ORDER BY pos', [docId])).rows;

// Netto und Steuer je Steuersatz; die Steuer wird je Satz einmal gerundet
function taxes(lines) {
  const by = new Map();
  for (const l of lines) by.set(Number(l.vat_rate), r2((by.get(Number(l.vat_rate)) || 0) + Number(l.amount)));
  return [...by].sort((a, b) => a[0] - b[0]).map(([rate, net]) => ({ rate, net, vat: vatOf(net, rate) }));
}
// Kopfwerte eines Belegs aus seinen Positionen. Bei mehreren Steuersätzen steht im Kopf der Satz mit dem größten Nettobetrag.
function head(lines) {
  const t = taxes(lines), one = lines.length === 1 ? lines[0] : null;
  const amount = r2(t.reduce((n, x) => n + x.net, 0)), vat = r2(t.reduce((n, x) => n + x.vat, 0));
  const first = lines.find(l => l.article_id);
  return {
    service: one ? one.service : `${lines[0].service} und ${lines.length - 1} weitere`,
    unit: one ? one.unit : 'Pauschal', qty: one ? one.qty : 1, price: one ? one.price : amount,
    amount, vat, gross: r2(amount + vat), vat_rate: t.reduce((m, x) => (x.net > m.net ? x : m), t[0]).rate, article_id: first ? first.article_id : null,
  };
}
const rateFor = (co, art) => co.small_business ? 0 : Number(art && art.vat_rate !== null ? art.vat_rate : co.vat_rate);

// x.lines: [{article_id, service, unit, qty, price}] oder eine einzelne Position direkt in x
async function createDoc(c, ctx, type, cu, x) {
  const at = x.at ? new Date(x.at) : new Date();
  const co = ctx.company;
  const lines = [];
  for (const l of x.lines || [{ service: x.service, unit: x.unit, qty: x.qty || 1, price: x.price }]) {
    const qty = r2(l.qty), price = r2(l.price), service = str(l.service, 300);
    if (!(qty > 0)) throw new UserError('Die Menge muss größer als 0 sein.');
    if (price < 0) throw new UserError('Der Preis darf nicht negativ sein.');
    // Lagerartikel erkennen: Leistungen aus der Preisliste heißen „Artikelnummer · Bezeichnung“
    const art = l.article_id !== undefined
      ? (l.article_id ? (await c.query('SELECT id, vat_rate FROM articles WHERE company_id=$1 AND id=$2', [co.id, l.article_id])).rows[0] : null)
      : (await c.query(`SELECT id, vat_rate FROM articles WHERE company_id=$1 AND ($2 = sku OR starts_with($2, sku || ' ·')) ORDER BY length(sku) DESC LIMIT 1`, [co.id, service])).rows[0];
    if (art && type !== 'Rechnung' && !Number.isInteger(qty)) throw new UserError(`${service}: Lagerware bitte in ganzen Einheiten angeben.`);
    lines.push({ article_id: art ? art.id : null, service, unit: str(l.unit || 'Pauschal', 40), qty, price, amount: mul(qty, price),
      vat_rate: l.vat_rate === undefined || co.small_business ? rateFor(co, art) : Number(l.vat_rate) }); // bestätigter Satz bleibt vom Angebot bis zur Rechnung
  }
  if (!lines.length) throw new UserError('Bitte mindestens eine Position angeben.');
  const h = head(lines);
  if (!(h.gross < 1e10)) throw new UserError('Der Betrag ist zu groß. Bitte Menge und Preis prüfen.');
  const no = await nextNo(c, co.id, PREFIX[type], at);
  const due = type === 'Rechnung' ? new Date(at.getTime() + (cu.pay_days ?? co.pay_days ?? 14) * DAY) : null;
  // Lieferhinweis aus der Kundennotiz übernehmen („Lieferhinweis: …“), sofern keiner mitkommt
  if (!x.ship_hint && cu.note) { const m = String(cu.note).match(/Lieferhinweis:\s*([^\n]+)/i); if (m) x = { ...x, ship_hint: m[1].trim() }; }
  const d = (await c.query(
    `INSERT INTO documents(company_id, no, type, customer_id, service, unit, qty, price, amount, vat_rate, vat, gross, status, date, due, from_no, created_by, created_at, article_id, ship_hint, customer_ref, delivered_at, request_key, period)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$14,$18,$19,$20,$21,$22,$23) RETURNING *`,
    [co.id, no, type, cu.id, h.service, h.unit, h.qty, h.price, h.amount, h.vat_rate, h.vat, h.gross,
      x.status, at, due, x.from || null, ctx.user ? ctx.user.id : null, h.article_id, str(x.ship_hint, 300), str(x.customer_ref, 80), x.delivered_at || null, str(x.request_key, 80), str(x.period, 60)])).rows[0];
  d.lines = [];
  for (const [i, l] of lines.entries()) {
    d.lines.push((await c.query(
      `INSERT INTO document_lines(company_id, document_id, pos, article_id, service, unit, qty, price, amount, vat_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [co.id, d.id, i + 1, l.article_id, l.service, l.unit, l.qty, l.price, l.amount, l.vat_rate])).rows[0]);
  }
  if (type === 'Auftrag' && !ctx.silent) await push.notify(c, co.id, { title: 'Neuer Auftrag', body: d.no, url: `/app/#auftrag/${d.id}`, tag: 'auftrag', exceptUserId: ctx.user ? ctx.user.id : null });
  return d;
}

// Eingaben für Positionen prüfen und fehlende Preise aus der Preisliste ergänzen
const MAX_LINES = 500;
async function cleanLines(c, co, list) {
  if (!Array.isArray(list) || !list.length) throw new UserError('Bitte mindestens eine Position angeben.');
  if (list.length > MAX_LINES) throw new UserError(`Höchstens ${MAX_LINES} Positionen je Beleg.`);
  const out = [];
  for (const [i, raw] of list.entries()) {
    const l = raw || {}, where = `Position ${i + 1}`;
    let art = null, service = str(l.service, 300);
    if (l.article_id) {
      art = (await c.query('SELECT * FROM articles WHERE id::text=$1 AND company_id=$2', [String(l.article_id), co.id])).rows[0];
      if (!art) throw new UserError(`${where}: Artikel nicht gefunden.`, 404);
      service = `${art.sku} · ${art.name}`;
    } else {
      if (!service) throw new UserError(`${where}: bitte einen Artikel oder eine Leistung angeben.`);
      art = (await c.query(`SELECT * FROM articles WHERE company_id=$1 AND ($2 = sku OR starts_with($2, sku || ' ·')) ORDER BY length(sku) DESC LIMIT 1`, [co.id, service])).rows[0] || null;
    }
    const label = art ? art.sku : service;
    const qty = Number(l.qty);
    if (!(qty > 0) || qty > 1e6) throw new UserError(`${where} (${label}): bitte eine Menge größer als 0 eingeben.`);
    if (art && !Number.isInteger(qty)) throw new UserError(`${where} (${label}): Lagerware bitte in ganzen Einheiten (${art.unit}) bestellen.`);
    const listed = (await c.query(`SELECT price, unit FROM services WHERE company_id=$1 AND (name = $2 OR ($3::text IS NOT NULL AND starts_with(name, $3 || ' ·'))) ORDER BY position LIMIT 1`,
      [co.id, service, art ? art.sku : null])).rows[0];
    let price = l.price;
    if (price === undefined || price === null || price === '') {
      if (!listed || !(listed.price > 0)) throw new UserError(`${where} (${label}): In der Preisliste steht kein Preis. Bitte einen Preis angeben.`);
      price = listed.price;
    }
    price = Number(price);
    if (!(price >= 0) || price > 1e7) throw new UserError(`${where} (${label}): Der Preis ist ungültig.`);
    // Lagerware wird immer in der Verpackungseinheit des Artikels geführt
    out.push({ article_id: art ? art.id : null, service, unit: art ? art.unit : str(l.unit, 40) || (listed && listed.unit) || 'Pauschal', qty, price });
  }
  return out;
}

// Auftrag ohne Angebot anlegen. Dieselbe Bestellnummer desselben Kunden ergibt nie einen zweiten Auftrag.
async function createOrder(c, ctx, f, { quiet = false } = {}) {
  const co = ctx.company;
  const cu = await getCustomer(c, co.id, f.customerId);
  if (cu.anonymized) throw new UserError('Für anonymisierte Kunden können keine Aufträge angelegt werden.');
  const ref = str(f.ref, 1000), key = str(f.request_key, 80);
  if (ref.length > 80) throw new UserError('Die Bestellnummer ist zu lang (höchstens 80 Zeichen).');
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('auftrag:' || $1::text))`, [co.id]); // gleichzeitige Eingänge nacheinander
  // Netzabbruch und erneutes Senden desselben Formulars ergibt denselben Auftrag
  const again = key && (await c.query(`SELECT * FROM documents WHERE company_id=$1 AND request_key=$2`, [co.id, key])).rows[0];
  if (again) return { order: again, repeated: true, message: `Auftrag ${again.no} ist angelegt.` };
  const ex = ref && (await c.query(`SELECT * FROM documents WHERE company_id=$1 AND customer_id=$2 AND type='Auftrag' AND status<>'storniert' AND lower(customer_ref)=lower($3)`, [co.id, cu.id, ref])).rows[0];
  if (ex) return { order: ex, repeated: true, message: `Bestellung ${ref} von ${cu.name} gibt es schon als ${ex.no}. Es wurde nichts angelegt.` };
  await setStage(c, cu, 'Auftrag'); // erst Kunde, dann Nummernkreis sperren, wie bei der Angebotsannahme
  const d = await createDoc(c, ctx, 'Auftrag', cu, { lines: await cleanLines(c, co, f.lines), status: 'in Arbeit', ship_hint: f.ship_hint, customer_ref: ref, request_key: key });
  await audit(c, ctx, `Auftrag ${d.no} für ${cu.no} direkt angelegt${ref ? `, Bestellnummer ${ref}` : ''} (${d.lines.length} Positionen)`);
  if (!quiet) await log(c, ctx, null, `Auftrag ${d.no} über ${eur(d.gross)} für ${cu.name} angelegt${ref ? `, Bestellnummer ${ref}` : ''}`, true);
  return { order: d, repeated: false, message: `Auftrag ${d.no} ist angelegt.` };
}

// Was der Kunde laut Zustellung angenommen hat. Dienstleistungen zählen voll, Lagerware nur mit geprüfter Menge.
async function acceptedLines(c, d) {
  const lines = await linesOf(c, d.id);
  if (!lines.some(l => l.article_id)) return { lines, stock: false, delivered_at: null };
  const dn = (await c.query('SELECT * FROM delivery_notes WHERE order_id=$1', [d.id])).rows[0];
  if (!dn || !dn.delivered_at) throw new UserError(`${d.no} enthält Lagerware. Die Rechnung ist erst möglich, wenn die Zustellung bestätigt ist.`, 409);
  if (dn.deviation === 'offen') throw new UserError(`Zu ${dn.no} ist eine Abweichung offen (Bruch oder Fehlmenge). Bitte zuerst klären, dann entsteht die Rechnung.`, 409);
  const got = new Map((await c.query('SELECT line_id, SUM(qty_units - damaged_units - missing_units)::int AS n FROM pick_lines WHERE pick_id=$1 GROUP BY line_id', [dn.pick_id])).rows.map(r => [r.line_id, r.n]));
  return { lines: lines.map(l => (l.article_id ? { ...l, qty: got.get(l.id) || 0 } : l)).filter(l => l.qty > 0), stock: true, delivered_at: dn.delivered_at };
}

// Was für eine gültige Rechnung noch fehlt (§ 14 UStG)
function invoiceGaps(co, cu) {
  const out = [];
  if (!co.street || !co.zip || !co.city) out.push('Anschrift der Firma');
  if (!co.tax_no && !co.vat_id) out.push('Steuernummer oder USt-IdNr.');
  if (!cu.street && !cu.city) out.push('Anschrift des Kunden');
  return out;
}

// Nach bestätigter Zustellung ohne offene Abweichung: Auftrag abschließen und berechnen, ohne dass jemand klickt.
// Gibt den Satz für die Rückmeldung zurück.
async function invoiceDelivered(c, ctx, orderId) {
  const co = ctx.company, d = await getDoc(c, co.id, orderId, true);
  // In der Demo zum Anklicken schreibt das vorhandene Programm die Rechnung, wie in der Präsentation erzählt
  if (d.status !== 'in Arbeit' || co.demo_expires_at || !await flowOn(c, co.id, 5)) return '';
  const gaps = co.is_demo ? [] : invoiceGaps(co, await getCustomer(c, co.id, d.customer_id));
  if (gaps.length) {
    await log(c, ctx, 5, `Rechnung zu ${d.no} wartet: Es fehlt ${gaps.join(', ')}`);
    return `Die Rechnung wartet noch, es fehlt: ${gaps.join(', ')}.`;
  }
  return docAction(c, ctx, d.id, 'finish');
}

async function createOffer(c, ctx, f) {
  const cu = await getCustomer(c, ctx.company.id, f.customerId);
  if (cu.anonymized) throw new UserError('Für anonymisierte Kunden können keine Angebote erstellt werden.');
  if (!f.lines && !str(f.service)) throw new UserError('Bitte eine Leistung angeben.');
  const d = await createDoc(c, ctx, 'Angebot', cu, f.lines
    ? { lines: await cleanLines(c, ctx.company, f.lines), status: 'Entwurf', ship_hint: f.ship_hint }
    : { service: f.service, unit: f.unit, qty: f.qty, price: f.price, status: 'Entwurf' });
  await audit(c, ctx, `Angebot ${d.no} als Entwurf angelegt`);
  await log(c, ctx, 2, `Angebotsentwurf ${d.no} über ${eur(d.gross)} für ${cu.name} angelegt, wartet auf Freigabe`, true);
  return d;
}

function docMailBody(company, d, cu, intro) {
  const lines = [
    `Guten Tag${cu.contact ? ' ' + cu.contact : ''},`, '', intro, '',
    `${d.type} ${d.no} vom ${fmtD(d.date)}`,
    ...d.lines.map(l => `${l.qty} × ${l.service} (${l.unit}) à ${eur(l.price)}`),
    `Netto ${eur(d.amount)}${taxes(d.lines).filter(t => t.rate > 0).map(t => `, zzgl. ${t.rate} % USt. ${eur(t.vat)}`).join('')}`,
    `Gesamt ${eur(d.gross)}`,
  ];
  if (company.small_business) lines.push('Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.');
  if (d.type === 'Rechnung') {
    lines.push('', `Bitte überweisen Sie den Betrag bis zum ${fmtD(d.due)}${company.iban ? ` auf das Konto ${company.iban}${company.bank ? ' (' + company.bank + ')' : ''}` : ''}, Verwendungszweck ${d.no}.`);
  }
  return lines.join('\n');
}

// Aktionen auf einem Beleg. Gibt eine kurze Meldung für den Nutzer zurück.
async function docAction(c, ctx, id, action) {
  const d = await getDoc(c, ctx.company.id, id, true);
  const cu = await getCustomer(c, ctx.company.id, d.customer_id);
  const co = ctx.company;
  d.lines = await linesOf(c, d.id);
  const bad = () => { throw new UserError('Diese Aktion passt nicht zum aktuellen Stand des Belegs. Bitte Seite neu laden.', 409); };

  if (action === 'release') {
    if (d.type !== 'Angebot' || d.status !== 'Entwurf') bad();
    await c.query(`UPDATE documents SET status='gesendet', date=now() WHERE id=$1`, [id]);
    d.date = new Date();
    await setStage(c, cu, 'Angebot');
    let note = '';
    if (cu.email && !cu.anonymized) {
      const m = await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: id, flow: 2,
        subject: `Ihr Angebot ${d.no} von ${co.name}`, body: docMailBody(co, d, cu, 'vielen Dank für Ihr Interesse. Gerne bieten wir Ihnen an:') });
      if (m) note = m.status === 'wartet' ? ` und per E-Mail an ${cu.email} versendet` : `, E-Mail an ${cu.email} liegt im Postausgang`;
    }
    await log(c, ctx, 2, `Angebot ${d.no} an ${cu.name} freigegeben${note}`, true);
    await audit(c, ctx, `Angebot ${d.no} freigegeben`);
    return `Angebot ${d.no} ist freigegeben. Das Nachfassen übernimmt das System.`;
  }
  if (action === 'accept') {
    if (d.type !== 'Angebot' || d.status !== 'gesendet') bad();
    await c.query(`UPDATE documents SET status='angenommen' WHERE id=$1`, [id]);
    await setStage(c, cu, 'Auftrag');
    await audit(c, ctx, `Angebot ${d.no} als angenommen markiert`);
    if (await flowOn(c, co.id, 4)) {
      const ab = await createDoc(c, ctx, 'Auftrag', cu, { lines: d.lines, status: 'in Arbeit', from: d.no, ship_hint: d.ship_hint });
      let note = '';
      if (cu.email && !cu.anonymized) {
        const m = await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: ab.id, flow: 4,
          subject: `Auftragsbestätigung ${ab.no}`, body: docMailBody(co, ab, cu, 'vielen Dank für Ihren Auftrag. Hiermit bestätigen wir:') });
        if (m) note = ', Auftragsbestätigung per E-Mail';
      }
      await log(c, ctx, 4, `${cu.name} hat ${d.no} angenommen: Auftrag ${ab.no} automatisch angelegt${note}`);
      return `Auftrag ${ab.no} wurde automatisch angelegt.`;
    }
    return `Angebot ${d.no} ist angenommen.`;
  }
  if (action === 'decline') {
    if (d.type !== 'Angebot' || !['gesendet', 'Entwurf'].includes(d.status)) bad();
    await c.query(`UPDATE documents SET status='abgelehnt' WHERE id=$1`, [id]);
    await audit(c, ctx, `Angebot ${d.no} als abgelehnt markiert`);
    return `Angebot ${d.no} ist als abgelehnt markiert.`;
  }
  if (action === 'finish') {
    if (d.type !== 'Auftrag' || d.status !== 'in Arbeit') bad();
    const got = await acceptedLines(c, d);
    await c.query(`UPDATE documents SET status='erledigt' WHERE id=$1`, [id]);
    if (!got.lines.length) {
      await audit(c, ctx, `Auftrag ${d.no} als erledigt markiert, nichts angenommen, keine Rechnung`);
      await log(c, ctx, null, `Auftrag ${d.no} erledigt: ${cu.name} hat nichts angenommen, es entsteht keine Rechnung`, true);
      return `Auftrag ${d.no} ist erledigt. Der Kunde hat nichts angenommen, deshalb entsteht keine Rechnung.`;
    }
    await setStage(c, cu, 'Kunde');
    await audit(c, ctx, `Auftrag ${d.no} als erledigt markiert`);
    if (await flowOn(c, co.id, 5)) {
      const re = await createDoc(c, ctx, 'Rechnung', cu, { lines: got.lines, status: 'offen', from: d.no, ship_hint: d.ship_hint, customer_ref: d.customer_ref, delivered_at: got.delivered_at });
      let note = '';
      if (cu.email && !cu.anonymized) {
        const m = await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: re.id, flow: 5,
          subject: `Rechnung ${re.no} von ${co.name}`, body: docMailBody(co, re, cu, 'vielen Dank für Ihren Auftrag. Für unsere Leistung berechnen wir:') });
        if (m) note = m.status === 'wartet' ? ', per E-Mail versendet' : ', E-Mail liegt im Postausgang';
      }
      await log(c, ctx, 5, `Auftrag ${d.no} erledigt: Rechnung ${re.no} über ${eur(re.gross)} automatisch erstellt${note}`);
      return `Rechnung ${re.no} wurde automatisch erstellt.`;
    }
    return `Auftrag ${d.no} ist erledigt.`;
  }
  if (action === 'pay') {
    if (d.type !== 'Rechnung' || d.status !== 'offen') bad();
    return mahnung().bookPayment(c, ctx, d, cu);
  }
  if (action === 'dun') return (await mahnung().approve(c, ctx, d, cu)).message;
  if (action === 'cancel') {
    // GoBD: Rechnungen werden nicht gelöscht, sondern storniert. Der Beleg bleibt erhalten.
    if (d.type === 'Auftrag') {
      if (d.status !== 'in Arbeit') bad();
      const pick = (await c.query('SELECT * FROM picks WHERE order_id=$1 FOR UPDATE', [id])).rows[0];
      if (pick && pick.status !== 'offen') throw new UserError(`Die Ware zu ${d.no} ist schon gepackt. Der Auftrag lässt sich nicht mehr stornieren.`, 409);
      if ((await c.query(`SELECT 1 FROM documents WHERE company_id=$1 AND type='Rechnung' AND from_no=$2`, [co.id, d.no])).rows.length) throw new UserError(`Zu ${d.no} gab es schon eine Rechnung. Der Auftrag bleibt bestehen.`, 409);
      if (pick) await c.query('DELETE FROM picks WHERE id=$1', [pick.id]); // Reservierung aufheben
      await c.query(`UPDATE documents SET status='storniert' WHERE id=$1`, [id]);
      await require('./touren').dropOrder(c, co, id); // von der geplanten Tour nehmen
      await audit(c, ctx, `Auftrag ${d.no} storniert${pick ? `, Reservierung ${pick.no} aufgehoben` : ''}`);
      await log(c, ctx, null, `Auftrag ${d.no} storniert${pick ? ', die reservierte Ware ist wieder frei' : ''}`, true);
      return `Auftrag ${d.no} ist storniert.${pick ? ' Die reservierte Ware ist wieder frei.' : ''}`;
    }
    if (d.type !== 'Rechnung' || d.status !== 'offen') bad();
    await c.query(`UPDATE documents SET status='storniert' WHERE id=$1`, [id]);
    // Stornobeleg mit eigener Nummer: dieselben Positionen mit umgekehrtem Vorzeichen
    const no = await nextNo(c, co.id, PREFIX.Storno);
    const st = (await c.query(
      `INSERT INTO documents(company_id, no, type, customer_id, service, unit, qty, price, amount, vat_rate, vat, gross, status, from_no, created_by, ship_hint, customer_ref, delivered_at, period)
       SELECT company_id, $2, 'Storno', customer_id, service, unit, -qty, price, -amount, vat_rate, -vat, -gross, 'erstellt', no, $3, ship_hint, customer_ref, delivered_at, period FROM documents WHERE id=$1 RETURNING *`,
      [id, no, ctx.user ? ctx.user.id : null])).rows[0];
    await c.query(`INSERT INTO document_lines(company_id, document_id, pos, article_id, service, unit, qty, price, amount, vat_rate)
                   SELECT company_id, $2, pos, article_id, service, unit, -qty, price, -amount, vat_rate FROM document_lines WHERE document_id=$1`, [id, st.id]);
    st.lines = await linesOf(c, st.id);
    // Der Auftrag lässt sich danach richtig neu berechnen
    const back = d.from_no ? (await c.query(`UPDATE documents SET status='in Arbeit' WHERE company_id=$1 AND no=$2 AND type='Auftrag' AND status='erledigt' RETURNING no`, [co.id, d.from_no])).rows[0] : null;
    if (cu.email && !cu.anonymized) {
      await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: st.id, flow: 5,
        subject: `Storno ${no} zu Rechnung ${d.no}`, body: docMailBody(co, st, cu, `unsere Rechnung ${d.no} ist storniert. Bitte überweisen Sie dazu nichts mehr.`) });
    }
    await audit(c, ctx, `Rechnung ${d.no} storniert mit ${no}${back ? `, Auftrag ${back.no} wieder offen` : ''}`);
    await log(c, ctx, null, `Rechnung ${d.no} storniert, Stornobeleg ${no} erstellt${d.paid > 0 ? `. ${eur(d.paid)} waren schon bezahlt und sind zu erstatten oder zu verrechnen` : ''}`, true);
    return `Rechnung ${d.no} ist storniert, Stornobeleg ${no} ist erstellt.${back ? ` ${back.no} kann neu berechnet werden.` : ''}${d.paid > 0 ? ` Achtung: ${eur(d.paid)} waren schon bezahlt, bitte erstatten oder verrechnen.` : ''}`;
  }
  if (action === 'delete') {
    if (d.type === 'Rechnung') throw new UserError('Rechnungen dürfen nicht gelöscht werden (GoBD). Nutze „Stornieren“.');
    if (!(d.type === 'Angebot' && ['Entwurf', 'abgelehnt'].includes(d.status))) throw new UserError('Nur Angebotsentwürfe und abgelehnte Angebote können gelöscht werden.');
    await c.query('UPDATE outbox SET document_id=NULL WHERE document_id=$1', [id]);
    await c.query('DELETE FROM documents WHERE id=$1', [id]);
    await audit(c, ctx, `${d.type} ${d.no} gelöscht`);
    return `${d.no} gelöscht.`;
  }
  throw new UserError('Unbekannte Aktion.');
}

// ---------- Zeitgesteuerte Regeln (läuft regelmäßig im Hintergrund) ----------
async function runTimedRules(c, ctx, now = new Date()) {
  const co = ctx.company;
  let n = 0;
  if (await flowOn(c, co.id, 3)) {
    const { rows } = await c.query(
      `SELECT d.*, cu.name AS cname, cu.contact, cu.email, cu.anonymized FROM documents d JOIN customers cu ON cu.id=d.customer_id
        WHERE d.company_id=$1 AND d.type='Angebot' AND d.status='gesendet' AND NOT d.followed_up AND d.date <= $2 FOR UPDATE OF d`,
      [co.id, new Date(now - 3 * DAY)]);
    for (const d of rows) {
      await c.query('UPDATE documents SET followed_up=true WHERE id=$1', [d.id]);
      if (d.email && !d.anonymized) {
        await queueMail(c, co, { to: d.email, customerId: d.customer_id, documentId: d.id, flow: 3,
          subject: `Kurze Nachfrage zu Ihrem Angebot ${d.no}`,
          body: `Guten Tag${d.contact ? ' ' + d.contact : ''},\n\nwir wollten kurz nachfragen, ob Sie unser Angebot ${d.no} über ${eur(d.gross)} erhalten haben und ob noch Fragen offen sind. Wir freuen uns auf Ihre Rückmeldung.` });
      }
      await log(c, ctx, 3, `Nachfassen: ${d.no} an ${d.cname} ist seit 3 Tagen offen${d.email ? ', Nachfrage per E-Mail erstellt' : ', bitte anrufen (keine E-Mail hinterlegt)'}`);
      n++;
    }
  }
  if (await flowOn(c, co.id, 7)) n += await mahnung().runReminders(c, ctx, now);
  if (await flowOn(c, co.id, 15)) n += await regal().noteDue(c, ctx, now);
  return n;
}

// ---------- Einstellungen ----------
async function setFlow(c, ctx, flowId, enabled) {
  const f = FLOWS.find(x => x.id === Number(flowId));
  if (!f) throw new UserError('Unbekannte Automatisierung.');
  await c.query(`INSERT INTO flow_settings(company_id, flow_id, enabled) VALUES ($1,$2,$3)
                 ON CONFLICT (company_id, flow_id) DO UPDATE SET enabled=EXCLUDED.enabled`, [ctx.company.id, f.id, !!enabled]);
  await audit(c, ctx, `Automatisierung „${f.name}“ ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}`);
}

module.exports = {
  UserError, DAY, r2, mul, vatOf, eur, fmtD, flowOn, log, audit, nextNo, str,
  createCustomer, updateCustomer, eraseCustomer, getCustomer, setStage, docMailBody, getDoc, linesOf, taxes, head, rateFor, createDoc, createOffer, createOrder, invoiceGaps, invoiceDelivered, docAction, runTimedRules, setFlow,
};
