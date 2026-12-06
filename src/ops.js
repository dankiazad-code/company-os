'use strict';
// Fachlogik: Kunden, Belege, Automatisierungen. Alle Funktionen laufen in einer Transaktion (c).
const { FLOWS } = require('./catalog');
const { queueMail } = require('./mail');

class UserError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const DAY = 864e5;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const eur = n => (Number(n) || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fmtD = d => new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });
const PREFIX = { Angebot: 'AN', Auftrag: 'AB', Rechnung: 'RE' };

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
    `INSERT INTO customers(company_id, no, name, contact, email, phone, street, zip, city, source, consent, consent_at, note, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $11 THEN COALESCE($14, now()) END,$12,$13,COALESCE($14, now()),COALESCE($14, now())) RETURNING *`,
    [ctx.company.id, no, d.name, d.contact, d.email, d.phone, d.street, d.zip, d.city, d.source, d.consent, d.note, ctx.user ? ctx.user.id : null, at]);
  const cu = r.rows[0];
  await audit(c, ctx, `Kunde ${cu.no} angelegt${cu.consent ? ' (mit Einwilligung)' : ''}${viaWebsite ? ' über das Website-Formular' : ''}`);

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
    `UPDATE customers SET name=$3, contact=$4, email=$5, phone=$6, street=$7, zip=$8, city=$9, source=$10, consent=$11, consent_at=$12, note=$13, updated_at=now()
      WHERE id=$1 AND company_id=$2`,
    [id, ctx.company.id, d.name, d.contact, d.email, d.phone, d.street, d.zip, d.city, d.source, d.consent, consentAt, d.note]);
  const changes = Object.keys(d).filter(k => String(d[k]) !== String(cu[k])).join(', ');
  await audit(c, ctx, `Kunde ${cu.no} geändert${changes ? ': ' + changes : ''}`);
}

// Art. 17 DSGVO: ohne Belege vollständig löschen, mit Belegen (Aufbewahrungspflicht) Kontaktdaten entfernen.
async function eraseCustomer(c, ctx, id) {
  const cu = await getCustomer(c, ctx.company.id, id);
  const n = (await c.query('SELECT count(*)::int AS n FROM documents WHERE customer_id=$1', [id])).rows[0].n;
  if (n === 0) {
    await c.query('DELETE FROM outbox WHERE customer_id=$1', [id]);
    await c.query('DELETE FROM customers WHERE id=$1', [id]);
    await audit(c, ctx, `Kunde ${cu.no} vollständig gelöscht (Art. 17 DSGVO)`);
    return { mode: 'deleted' };
  }
  await c.query(
    `UPDATE customers SET contact='', email='', phone='', note='', consent=false, consent_at=NULL, anonymized=true, updated_at=now() WHERE id=$1`, [id]);
  await c.query(`UPDATE outbox SET to_addr='(entfernt)', body='(entfernt nach Art. 17 DSGVO)' WHERE customer_id=$1`, [id]);
  await audit(c, ctx, `Kunde ${cu.no}: Kontaktdaten gelöscht, Name und Belege bleiben wegen Aufbewahrungspflicht (Art. 17 Abs. 3 DSGVO, § 147 AO)`);
  return { mode: 'restricted' };
}

// ---------- Belege ----------
async function createDoc(c, ctx, type, cu, x) {
  const at = x.at ? new Date(x.at) : new Date();
  const no = await nextNo(c, ctx.company.id, PREFIX[type], at);
  const qty = r2(x.qty || 1), price = r2(x.price);
  if (!(qty > 0)) throw new UserError('Die Menge muss größer als 0 sein.');
  if (price < 0) throw new UserError('Der Preis darf nicht negativ sein.');
  const amount = r2(qty * price);
  const rate = ctx.company.small_business ? 0 : Number(ctx.company.vat_rate);
  const vat = r2(amount * rate / 100);
  const due = type === 'Rechnung' ? new Date(at.getTime() + 14 * DAY) : null;
  // Lagerartikel erkennen: Leistungen aus der Preisliste heißen „Artikelnummer · Bezeichnung“
  // Lieferhinweis aus der Kundennotiz übernehmen („Lieferhinweis: …“), sofern keiner mitkommt
  if (!x.ship_hint && cu.note) { const m = String(cu.note).match(/Lieferhinweis:\s*([^\n]+)/i); if (m) x = { ...x, ship_hint: m[1].trim() }; }
  const art = (await c.query(`SELECT id FROM articles WHERE company_id=$1 AND ($2 = sku OR $2 LIKE sku || ' ·%') ORDER BY length(sku) DESC LIMIT 1`,
    [ctx.company.id, str(x.service, 300)])).rows[0];
  const r = await c.query(
    `INSERT INTO documents(company_id, no, type, customer_id, service, unit, qty, price, amount, vat_rate, vat, gross, status, date, due, from_no, created_by, created_at, article_id, ship_hint)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$14,$18,$19) RETURNING *`,
    [ctx.company.id, no, type, cu.id, str(x.service, 300), str(x.unit || 'Pauschal', 40), qty, price, amount, rate, vat, r2(amount + vat),
      x.status, at, due, x.from || null, ctx.user ? ctx.user.id : null, art ? art.id : null, str(x.ship_hint, 300)]);
  return r.rows[0];
}

async function createOffer(c, ctx, f) {
  const cu = await getCustomer(c, ctx.company.id, f.customerId);
  if (cu.anonymized) throw new UserError('Für anonymisierte Kunden können keine Angebote erstellt werden.');
  if (!str(f.service)) throw new UserError('Bitte eine Leistung angeben.');
  const d = await createDoc(c, ctx, 'Angebot', cu, { service: f.service, unit: f.unit, qty: f.qty, price: f.price, status: 'Entwurf' });
  await audit(c, ctx, `Angebot ${d.no} als Entwurf angelegt`);
  await log(c, ctx, 2, `Angebotsentwurf ${d.no} über ${eur(d.gross)} für ${cu.name} angelegt, wartet auf Freigabe`, true);
  return d;
}

function docMailBody(company, d, cu, intro) {
  const lines = [
    `Guten Tag${cu.contact ? ' ' + cu.contact : ''},`, '', intro, '',
    `${d.type} ${d.no} vom ${fmtD(d.date)}`,
    `${d.qty} × ${d.service} (${d.unit}) à ${eur(d.price)}`,
    `Netto ${eur(d.amount)}${d.vat_rate > 0 ? `, zzgl. ${Number(d.vat_rate)} % USt. ${eur(d.vat)}` : ''}`,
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
      const ab = await createDoc(c, ctx, 'Auftrag', cu, { service: d.service, unit: d.unit, qty: d.qty, price: d.price, status: 'in Arbeit', from: d.no, ship_hint: d.ship_hint });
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
    await c.query(`UPDATE documents SET status='erledigt' WHERE id=$1`, [id]);
    await setStage(c, cu, 'Kunde');
    await audit(c, ctx, `Auftrag ${d.no} als erledigt markiert`);
    if (await flowOn(c, co.id, 5)) {
      const re = await createDoc(c, ctx, 'Rechnung', cu, { service: d.service, unit: d.unit, qty: d.qty, price: d.price, status: 'offen', from: d.no });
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
    await c.query(`UPDATE documents SET status='bezahlt', paid_at=now() WHERE id=$1`, [id]);
    await log(c, ctx, 6, `Zahlung ${eur(d.gross)} von ${cu.name} gebucht, ${d.no} bezahlt`, true);
    await audit(c, ctx, `Zahlung zu ${d.no} gebucht`);
    if (await flowOn(c, co.id, 8) && cu.email && !cu.anonymized) {
      const link = co.review_url ? `\n\nWenn Sie zufrieden waren, freuen wir uns sehr über eine kurze Bewertung:\n${co.review_url}` : '';
      await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: id, flow: 8,
        subject: `Vielen Dank, ${cu.contact || cu.name}`,
        body: `Guten Tag${cu.contact ? ' ' + cu.contact : ''},\n\nIhre Zahlung zu ${d.no} ist eingegangen. Vielen Dank für Ihr Vertrauen.${link}` });
      await log(c, ctx, 8, `Dankes-E-Mail${co.review_url ? ' mit Bewertungslink' : ''} an ${cu.name} erstellt`);
      return 'Bezahlt. Die Dankes-E-Mail ist erstellt.';
    }
    return 'Zahlung gebucht.';
  }
  if (action === 'dun') {
    if (d.type !== 'Rechnung' || d.status !== 'offen' || d.second_dun) bad();
    await c.query(`UPDATE documents SET second_dun=true, reminded=GREATEST(reminded,2) WHERE id=$1`, [id]);
    if (cu.email && !cu.anonymized) {
      await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: id, flow: 7,
        subject: `2. Mahnung zu Rechnung ${d.no}`,
        body: docMailBody(co, d, cu, `leider konnten wir zu unserer Rechnung ${d.no} bis heute keinen Zahlungseingang feststellen, auch nicht nach unserer Zahlungserinnerung. Wir bitten Sie, den offenen Betrag innerhalb von 7 Tagen zu überweisen.`) });
    }
    await log(c, ctx, 7, `2. Mahnung zu ${d.no} an ${cu.name} freigegeben`, true);
    await audit(c, ctx, `2. Mahnung ${d.no} freigegeben`);
    return '2. Mahnung freigegeben.';
  }
  if (action === 'cancel') {
    // GoBD: Rechnungen werden nicht gelöscht, sondern storniert. Der Beleg bleibt erhalten.
    if (d.type !== 'Rechnung' || d.status !== 'offen') bad();
    await c.query(`UPDATE documents SET status='storniert' WHERE id=$1`, [id]);
    await audit(c, ctx, `Rechnung ${d.no} storniert`);
    await log(c, ctx, null, `Rechnung ${d.no} storniert`, true);
    return `Rechnung ${d.no} ist storniert. Sie bleibt zur Aufbewahrung im System.`;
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
  if (await flowOn(c, co.id, 7)) {
    const { rows } = await c.query(
      `SELECT d.*, cu.name AS cname, cu.contact, cu.email, cu.anonymized FROM documents d JOIN customers cu ON cu.id=d.customer_id
        WHERE d.company_id=$1 AND d.type='Rechnung' AND d.status='offen' AND d.reminded=0 AND d.date <= $2 FOR UPDATE OF d`,
      [co.id, new Date(now - 14 * DAY)]);
    for (const d of rows) {
      await c.query('UPDATE documents SET reminded=1 WHERE id=$1', [d.id]);
      if (d.email && !d.anonymized) {
        await queueMail(c, co, { to: d.email, customerId: d.customer_id, documentId: d.id, flow: 7,
          subject: `Zahlungserinnerung zu Rechnung ${d.no}`,
          body: `Guten Tag${d.contact ? ' ' + d.contact : ''},\n\nsicher ist es Ihrer Aufmerksamkeit entgangen: Unsere Rechnung ${d.no} über ${eur(d.gross)} war am ${fmtD(d.due)} fällig. Bitte überweisen Sie den Betrag${co.iban ? ' auf ' + co.iban : ''}, Verwendungszweck ${d.no}. Falls Sie bereits gezahlt haben, betrachten Sie diese E-Mail bitte als gegenstandslos.` });
      }
      await log(c, ctx, 7, `Zahlungserinnerung zu ${d.no} an ${d.cname}${d.email ? ' per E-Mail erstellt' : ' fällig (keine E-Mail hinterlegt)'}`);
      n++;
    }
  }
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
  UserError, DAY, r2, eur, fmtD, flowOn, log, audit, nextNo, str,
  createCustomer, updateCustomer, eraseCustomer, getCustomer, getDoc, createDoc, createOffer, docAction, runTimedRules, setFlow,
};
