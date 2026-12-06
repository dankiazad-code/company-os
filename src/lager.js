'use strict';
// Lager und Versand. Jede Bestandsänderung ist genau eine Zeile in stock_moves mit eindeutigem Bezug,
// deshalb ändert ein wiederholter Klick (zweimal buchen, Nachdruck, doppelte Übergabe) den Bestand nicht.
const ops = require('./ops');
const { UserError, str, audit, log } = ops;

const int = (v, name, min = 1) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new UserError(`${name}: bitte eine ganze Zahl ab ${min} eingeben.`);
  return n;
};
const dateOrNull = v => {
  const s = str(v, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s))) throw new UserError('Datum bitte im Format JJJJ-MM-TT.');
  return s;
};

// Belegnummern. Standard: WE-2026-001 usw. Musterfirma: DEMO-WE-01, DEMO-PL-01, DEMO-LS-3001, DEMO-BE-1001.
const MUSTER = { WE: n => `DEMO-WE-${String(n).padStart(2, '0')}`, PL: n => `DEMO-PL-${String(n).padStart(2, '0')}`, LS: n => `DEMO-LS-${3000 + n}`, BE: n => `DEMO-BE-${1000 + n}` };
async function whNo(c, co, kind) {
  if (co.wh_style !== 'muster') return ops.nextNo(c, co.id, kind);
  const r = await c.query(
    `INSERT INTO counters(company_id, kind, year, value) VALUES ($1,$2,0,1)
     ON CONFLICT (company_id, kind, year) DO UPDATE SET value = counters.value + 1 RETURNING value`, [co.id, 'm' + kind]);
  return MUSTER[kind](r.rows[0].value);
}

async function one(c, sql, args, msg) {
  const r = await c.query(sql, args);
  if (!r.rows.length) throw new UserError(msg, 404);
  return r.rows[0];
}
const staffOf = (c, co, id, label) => id ? one(c, 'SELECT * FROM staff WHERE id=$1 AND company_id=$2', [id, co.id], `${label}: Person nicht gefunden.`) : null;
const locOf = (c, co, id) => one(c, 'SELECT * FROM locations WHERE id=$1 AND company_id=$2', [id, co.id], 'Lagerplatz nicht gefunden.');
const artOf = (c, co, id) => one(c, 'SELECT * FROM articles WHERE id=$1 AND company_id=$2', [id, co.id], 'Artikel nicht gefunden.');
const fmtQty = (a, base) => a.per_unit > 1 ? `${base / a.per_unit} ${a.unit === 'Karton' ? (base / a.per_unit === 1 ? 'Karton' : 'Kartons') : a.unit} = ${base} ${a.base_unit}` : `${base} ${a.base_unit}`;

// Bestand je Platz (physisch) und reservierte Menge je Artikel
async function onHand(c, coId, articleId, locId) {
  const r = await c.query(
    `SELECT COALESCE(SUM(CASE WHEN to_loc=$3 THEN qty_base ELSE 0 END),0) - COALESCE(SUM(CASE WHEN from_loc=$3 THEN qty_base ELSE 0 END),0) AS n
       FROM stock_moves WHERE company_id=$1 AND article_id=$2 AND (to_loc=$3 OR from_loc=$3)`, [coId, articleId, locId]);
  return Number(r.rows[0].n);
}
async function reservedAt(c, coId, articleId, locId) {
  const r = await c.query(`SELECT COALESCE(SUM(qty_base),0) AS n FROM picks WHERE company_id=$1 AND article_id=$2 AND from_loc=$3 AND status='offen'`, [coId, articleId, locId]);
  return Number(r.rows[0].n);
}

// ---------- Stammdaten ----------
async function addArticle(c, ctx, f) {
  const co = ctx.company;
  const sku = str(f.sku, 40).toUpperCase(), name = str(f.name, 200);
  if (!sku || !name) throw new UserError('Bitte Artikelnummer und Bezeichnung eingeben.');
  const per = int(f.per_unit || 1, 'Inhalt je Einheit');
  const a = (await c.query(
    `INSERT INTO articles(company_id, sku, name, unit, per_unit, base_unit, track_batch) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (company_id, sku) DO NOTHING RETURNING *`,
    [co.id, sku, name, str(f.unit, 30) || 'Karton', per, str(f.base_unit, 30) || 'Stück', !!f.track_batch])).rows[0];
  if (!a) throw new UserError(`Artikelnummer ${sku} gibt es schon.`);
  // Artikel erscheint auch in der Preisliste, damit Angebote und Aufträge ihn führen.
  const price = Math.max(0, Number(f.price) || 0);
  const pos = (await c.query('SELECT COALESCE(MAX(position),-1)+1 AS p FROM services WHERE company_id=$1', [co.id])).rows[0].p;
  await c.query('INSERT INTO services(company_id, name, price, unit, position) VALUES ($1,$2,$3,$4,$5)', [co.id, `${sku} · ${name}`, price, a.unit, pos]);
  await audit(c, ctx, `Artikel ${sku} angelegt`);
  return a;
}
async function addLocation(c, ctx, f) {
  const code = str(f.code, 20).toUpperCase();
  if (!code) throw new UserError('Bitte ein Kürzel für den Platz eingeben, z. B. A-03.');
  const kind = f.kind === 'versand' ? 'versand' : 'lager';
  const l = (await c.query(`INSERT INTO locations(company_id, code, name, kind) VALUES ($1,$2,$3,$4) ON CONFLICT (company_id, code) DO NOTHING RETURNING *`,
    [ctx.company.id, code, str(f.name, 120), kind])).rows[0];
  if (!l) throw new UserError(`Platz ${code} gibt es schon.`);
  await audit(c, ctx, `Lagerplatz ${code} angelegt`);
  return l;
}
async function addStaff(c, ctx, f) {
  const name = str(f.name, 120);
  if (!name) throw new UserError('Bitte einen Namen eingeben.');
  const s = (await c.query('INSERT INTO staff(company_id, name, role) VALUES ($1,$2,$3) RETURNING *', [ctx.company.id, name, str(f.role, 80)])).rows[0];
  await audit(c, ctx, `Person ${name} im Lager-Team angelegt`);
  return s;
}
async function addPurchaseOrder(c, ctx, f) {
  const co = ctx.company;
  const a = await artOf(c, co, f.article_id);
  const supplier = str(f.supplier, 200);
  if (!supplier) throw new UserError('Bitte den Lieferanten eingeben.');
  const qty = int(f.qty_units, 'Menge');
  const no = await whNo(c, co, 'BE');
  const po = (await c.query(`INSERT INTO purchase_orders(company_id, no, supplier, article_id, qty_units, expected, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [co.id, no, supplier, a.id, qty, dateOrNull(f.expected), ctx.user ? ctx.user.id : null])).rows[0];
  await audit(c, ctx, `Einkaufsbestellung ${no} über ${qty} ${a.unit} ${a.sku} bei ${supplier} angelegt`);
  await log(c, ctx, null, `Einkauf: ${no} über ${qty} ${a.unit} ${a.sku} bei ${supplier} bestellt`, true);
  return po;
}

// Kundenauftrag mit Artikel verknüpfen (Lieferhinweis optional)
async function setOrderArticle(c, ctx, orderId, f) {
  const co = ctx.company;
  const d = await ops.getDoc(c, co.id, orderId, true);
  if (d.type !== 'Auftrag') throw new UserError('Nur Aufträge können geliefert werden.');
  const pick = (await c.query('SELECT 1 FROM picks WHERE order_id=$1', [d.id])).rows.length;
  if (f.article_id !== undefined) {
    if (pick) throw new UserError('Die Ware ist schon zugeteilt. Der Artikel lässt sich nicht mehr ändern.', 409);
    const a = f.article_id ? await artOf(c, co, f.article_id) : null;
    await c.query('UPDATE documents SET article_id=$2 WHERE id=$1', [d.id, a ? a.id : null]);
  }
  if (f.ship_hint !== undefined) await c.query('UPDATE documents SET ship_hint=$2 WHERE id=$1', [d.id, str(f.ship_hint, 300)]);
  await audit(c, ctx, `Lieferangaben zu Auftrag ${d.no} geändert`);
}

// ---------- 2 + 3 · Wareneingang und Einlagerung ----------
async function receive(c, ctx, poId, f) {
  const co = ctx.company;
  const po = await one(c, 'SELECT * FROM purchase_orders WHERE id=$1 AND company_id=$2 FOR UPDATE', [poId, co.id], 'Einkaufsbestellung nicht gefunden.');
  const done = (await c.query('SELECT * FROM receipts WHERE po_id=$1', [po.id])).rows[0];
  if (done) return { receipt: done, repeated: true, message: `Eingang ${done.no} ist bereits gebucht. Der Bestand bleibt unverändert.` };
  const a = await artOf(c, co, po.article_id);
  const loc = await locOf(c, co, f.location_id);
  const person = await staffOf(c, co, f.staff_id, 'Annahme');
  if (!person) throw new UserError('Bitte auswählen, wer die Ware angenommen hat.');
  const qty = int(f.qty_units, 'Gezählte Menge');
  const batch = str(f.batch, 40), bb = dateOrNull(f.best_before);
  if (a.track_batch && (!batch || !bb)) throw new UserError('Für diesen Artikel bitte Charge und Mindesthaltbarkeitsdatum eingeben.');
  const no = await whNo(c, co, 'WE');
  const base = qty * a.per_unit;
  const rec = (await c.query(
    `INSERT INTO receipts(company_id, no, po_id, supplier_doc, article_id, qty_units, qty_base, location_id, staff_id, batch, best_before, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [co.id, no, po.id, str(f.supplier_doc, 60), a.id, qty, base, loc.id, person.id, batch, bb, str(f.note, 500), ctx.user ? ctx.user.id : null])).rows[0];
  await c.query(`INSERT INTO stock_moves(company_id, article_id, to_loc, qty_base, kind, ref, batch, best_before, staff_id, user_id) VALUES ($1,$2,$3,$4,'eingang',$5,$6,$7,$8,$9)`,
    [co.id, a.id, loc.id, base, no, batch, bb, person.id, ctx.user ? ctx.user.id : null]);
  await c.query(`UPDATE purchase_orders SET status='erhalten' WHERE id=$1`, [po.id]);
  const diff = qty !== po.qty_units ? ` (bestellt ${po.qty_units}, Abweichung gemeldet)` : '';
  await audit(c, ctx, `Wareneingang ${no} zu ${po.no}: ${fmtQty(a, base)} ${a.sku} auf ${loc.code} durch ${person.name}${diff}`);
  await log(c, ctx, null, `Wareneingang ${no}: ${person.name} hat ${fmtQty(a, base)} ${a.sku} von ${po.supplier} angenommen und auf ${loc.code} eingelagert${diff}`, true);
  return { receipt: rec, repeated: false, message: `Eingang ${no} gebucht: ${fmtQty(a, base)} liegen jetzt auf ${loc.code}.` };
}

// ---------- 4 · Ware für den Auftrag zuteilen (Entnahmeauftrag) ----------
async function allocate(c, ctx, orderId, f) {
  const co = ctx.company;
  const d = await ops.getDoc(c, co.id, orderId, true);
  if (d.type !== 'Auftrag') throw new UserError('Ware kann nur einem Auftrag zugeteilt werden.');
  const existing = (await c.query('SELECT * FROM picks WHERE order_id=$1', [d.id])).rows[0];
  if (existing) return { pick: existing, repeated: true, message: `Für ${d.no} ist die Ware schon zugeteilt (${existing.no}). Nichts doppelt reserviert.` };
  if (!d.article_id) throw new UserError('Dem Auftrag ist noch kein Lagerartikel zugeordnet.');
  if (d.status === 'storniert') throw new UserError('Der Auftrag ist storniert.');
  const a = await artOf(c, co, d.article_id);
  const qtyU = Number(d.qty);
  if (!Number.isInteger(qtyU) || qtyU < 1) throw new UserError('Die Auftragsmenge muss eine ganze Zahl von Einheiten sein.');
  const from = await locOf(c, co, f.from_loc), to = await locOf(c, co, f.to_loc);
  if (from.id === to.id) throw new UserError('Quelle und Ziel müssen verschiedene Plätze sein.');
  // Zeilen des Artikels sperren, damit zwei gleichzeitige Zuteilungen nicht denselben Bestand nehmen
  await c.query('SELECT id FROM articles WHERE id=$1 FOR UPDATE', [a.id]);
  const base = qtyU * a.per_unit;
  const free = await onHand(c, co.id, a.id, from.id) - await reservedAt(c, co.id, a.id, from.id);
  if (free < base) throw new UserError(`Auf ${from.code} sind nur ${fmtQty(a, Math.max(0, free))} frei, gebraucht werden ${fmtQty(a, base)}.`, 409);
  const lot = (await c.query(`SELECT batch, best_before FROM stock_moves WHERE company_id=$1 AND article_id=$2 AND to_loc=$3 AND kind='eingang' ORDER BY best_before NULLS LAST, created_at LIMIT 1`,
    [co.id, a.id, from.id])).rows[0] || {};
  const no = await whNo(c, co, 'PL');
  const p = (await c.query(
    `INSERT INTO picks(company_id, no, order_id, article_id, qty_units, qty_base, from_loc, to_loc, batch, best_before, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [co.id, no, d.id, a.id, qtyU, base, from.id, to.id, lot.batch || '', lot.best_before || null, ctx.user ? ctx.user.id : null])).rows[0];
  const cu = await ops.getCustomer(c, co.id, d.customer_id);
  await audit(c, ctx, `Entnahmeauftrag ${no} zu ${d.no}: ${fmtQty(a, base)} von ${from.code} nach ${to.code} reserviert`);
  await log(c, ctx, null, `${d.no} für ${cu.name}: ${fmtQty(a, base)} ${a.sku} auf ${from.code} reserviert, Entnahmeauftrag ${no} liegt bereit`, true);
  return { pick: p, repeated: false, message: `Entnahmeauftrag ${no}: ${fmtQty(a, base)} sind für ${d.no} reserviert.` };
}

// ---------- 5 · Entnehmen, prüfen, packen ----------
async function confirmPick(c, ctx, pickId, f) {
  const co = ctx.company;
  const p = await one(c, 'SELECT * FROM picks WHERE id=$1 AND company_id=$2 FOR UPDATE', [pickId, co.id], 'Entnahmeauftrag nicht gefunden.');
  if (p.status !== 'offen') return { pick: p, repeated: true, message: `${p.no} ist schon gepackt. Der Bestand bleibt unverändert.` };
  const person = await staffOf(c, co, f.staff_id, 'Entnahme');
  if (!person) throw new UserError('Bitte auswählen, wer entnommen und gepackt hat.');
  if (Number(f.qty_units) !== p.qty_units) throw new UserError(`Bitte die entnommene Menge bestätigen: ${p.qty_units} laut Entnahmeauftrag.`);
  const a = await artOf(c, co, p.article_id);
  const from = await locOf(c, co, p.from_loc), to = await locOf(c, co, p.to_loc);
  if (await onHand(c, co.id, a.id, from.id) < p.qty_base) throw new UserError(`Auf ${from.code} liegt weniger als ${fmtQty(a, p.qty_base)}. Bitte Bestand prüfen.`, 409);
  await c.query(`INSERT INTO stock_moves(company_id, article_id, from_loc, to_loc, qty_base, kind, ref, batch, best_before, staff_id, user_id) VALUES ($1,$2,$3,$4,$5,'entnahme',$6,$7,$8,$9,$10)`,
    [co.id, a.id, from.id, to.id, p.qty_base, p.no, p.batch, p.best_before, person.id, ctx.user ? ctx.user.id : null]);
  await c.query(`UPDATE picks SET status='gepackt', picker_id=$2, picked_at=now() WHERE id=$1`, [p.id, person.id]);
  const d = await ops.getDoc(c, co.id, p.order_id);
  await audit(c, ctx, `Entnahme ${p.no} bestätigt: ${fmtQty(a, p.qty_base)} von ${from.code} nach ${to.code} durch ${person.name}`);
  await log(c, ctx, null, `${person.name} hat für ${d.no} ${fmtQty(a, p.qty_base)} von ${from.code} entnommen, geprüft, gepackt und auf ${to.code} bereitgestellt`, true);
  return { repeated: false, message: `Gepackt: ${fmtQty(a, p.qty_base)} stehen auf ${to.code} bereit.` };
}

// ---------- 6 · Lieferschein ----------
async function createDeliveryNote(c, ctx, pickId, f) {
  const co = ctx.company;
  const p = await one(c, 'SELECT * FROM picks WHERE id=$1 AND company_id=$2 FOR UPDATE', [pickId, co.id], 'Entnahmeauftrag nicht gefunden.');
  const ex = (await c.query('SELECT * FROM delivery_notes WHERE pick_id=$1', [p.id])).rows[0];
  if (ex) return { dn: ex, repeated: true, message: `Lieferschein ${ex.no} gibt es schon. Er wird mit derselben Nummer geöffnet.` };
  if (p.status !== 'gepackt') throw new UserError('Der Lieferschein entsteht erst, wenn die Ware gepackt ist.', 409);
  const person = await staffOf(c, co, f.staff_id, 'Lieferschein');
  if (!person) throw new UserError('Bitte auswählen, wer den Lieferschein erstellt.');
  const d = await ops.getDoc(c, co.id, p.order_id);
  const cu = await ops.getCustomer(c, co.id, d.customer_id);
  const shipTo = [cu.name, cu.street, [cu.zip, cu.city].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const no = await whNo(c, co, 'LS');
  const dn = (await c.query(
    `INSERT INTO delivery_notes(company_id, no, order_id, pick_id, qty_units, qty_base, packages, ship_to, ship_hint, staff_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [co.id, no, d.id, p.id, p.qty_units, p.qty_base, p.qty_units, shipTo, d.ship_hint || '', person.id, ctx.user ? ctx.user.id : null])).rows[0];
  await audit(c, ctx, `Lieferschein ${no} zu ${d.no} erstellt durch ${person.name}`);
  await log(c, ctx, null, `${person.name} hat Lieferschein ${no} für ${cu.name} (${d.no}) erstellt: ${p.qty_units} Packstücke`, true);
  return { dn, repeated: false, message: `Lieferschein ${no} ist erstellt.` };
}

// ---------- 7 · Übergabe an den Fahrer (Warenausgang) ----------
async function handOver(c, ctx, dnId, f) {
  const co = ctx.company;
  const dn = await one(c, 'SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2 FOR UPDATE', [dnId, co.id], 'Lieferschein nicht gefunden.');
  if (dn.handed_at) return { repeated: true, message: `${dn.no} wurde schon an ${dn.driver} übergeben. Der Bestand bleibt unverändert.` };
  const person = await staffOf(c, co, f.staff_id, 'Übergabe');
  if (!person) throw new UserError('Bitte auswählen, wer die Ware übergibt.');
  const driver = str(f.driver, 120), carrier = str(f.carrier, 120), tour = str(f.tour, 40);
  if (!driver) throw new UserError('Bitte den Namen des Fahrers eingeben.');
  if (!tour) throw new UserError('Bitte die Tour eingeben.');
  if (Number(f.packages) !== dn.packages) throw new UserError(`Bitte die übergebenen Packstücke bestätigen: ${dn.packages} laut Lieferschein.`);
  const p = await one(c, 'SELECT * FROM picks WHERE id=$1 FOR UPDATE', [dn.pick_id], 'Entnahme fehlt.');
  const a = await artOf(c, co, p.article_id);
  if (await onHand(c, co.id, a.id, p.to_loc) < p.qty_base) throw new UserError('Am Versandplatz liegt weniger Ware als auf dem Lieferschein. Bitte prüfen.', 409);
  await c.query(`INSERT INTO stock_moves(company_id, article_id, from_loc, qty_base, kind, ref, batch, best_before, staff_id, user_id) VALUES ($1,$2,$3,$4,'ausgang',$5,$6,$7,$8,$9)`,
    [co.id, a.id, p.to_loc, p.qty_base, dn.no, p.batch, p.best_before, person.id, ctx.user ? ctx.user.id : null]);
  await c.query(`UPDATE delivery_notes SET handed_at=now(), handed_by=$2, driver=$3, carrier=$4, tour=$5 WHERE id=$1`, [dn.id, person.id, driver, carrier, tour]);
  await c.query(`UPDATE picks SET status='versendet' WHERE id=$1`, [p.id]);
  const d = await ops.getDoc(c, co.id, dn.order_id);
  await audit(c, ctx, `Warenausgang ${dn.no}: ${dn.packages} Packstücke von ${person.name} an ${driver}${carrier ? ' (' + carrier + ')' : ''}, Tour ${tour}`);
  await log(c, ctx, null, `${d.no} ist unterwegs: ${person.name} hat ${dn.packages} Packstücke mit ${dn.no} an ${driver}${carrier ? ' (' + carrier + ')' : ''} übergeben, Tour ${tour}`, true);
  return { repeated: false, message: `Übergeben: ${d.no} ist mit ${driver} unterwegs.` };
}

// ---------- 8 · Zustellung bestätigen ----------
async function confirmDelivery(c, ctx, dnId, f) {
  const co = ctx.company;
  const dn = await one(c, 'SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2 FOR UPDATE', [dnId, co.id], 'Lieferschein nicht gefunden.');
  if (dn.delivered_at) return { repeated: true, message: `${dn.no} ist bereits als zugestellt bestätigt.` };
  if (!dn.handed_at) throw new UserError('Erst übergeben, dann zustellen.', 409);
  const rb = str(f.received_by, 120);
  if (!rb) throw new UserError('Bitte eingeben, wer die Ware beim Kunden angenommen hat.');
  await c.query('UPDATE delivery_notes SET delivered_at=now(), received_by=$2 WHERE id=$1', [dn.id, rb]);
  const d = await ops.getDoc(c, co.id, dn.order_id);
  await audit(c, ctx, `Zustellung ${dn.no} bestätigt, angenommen von ${rb}`);
  await log(c, ctx, null, `${d.no} zugestellt: ${rb} hat die Ware laut ${dn.no} angenommen`, true);
  return { repeated: false, message: `${d.no} ist als zugestellt bestätigt.` };
}

// ---------- Übersicht für die Oberfläche ----------
async function overview(db, co) {
  const id = co.id;
  const [articles, locations, staff, pos, receipts, picks, dns, stock, moves, reserved] = await Promise.all([
    db.query('SELECT * FROM articles WHERE company_id=$1 ORDER BY sku', [id]),
    db.query('SELECT * FROM locations WHERE company_id=$1 ORDER BY kind, code', [id]),
    db.query('SELECT * FROM staff WHERE company_id=$1 AND active ORDER BY created_at', [id]),
    db.query('SELECT * FROM purchase_orders WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query('SELECT * FROM receipts WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query('SELECT * FROM picks WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query('SELECT * FROM delivery_notes WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query(`SELECT article_id, loc AS location_id, SUM(q)::int AS qty_base FROM (
                SELECT article_id, to_loc AS loc, qty_base AS q FROM stock_moves WHERE company_id=$1 AND to_loc IS NOT NULL
                UNION ALL SELECT article_id, from_loc, -qty_base FROM stock_moves WHERE company_id=$1 AND from_loc IS NOT NULL) x
              GROUP BY article_id, loc`, [id]),
    db.query('SELECT * FROM stock_moves WHERE company_id=$1 ORDER BY created_at DESC, id DESC LIMIT 200', [id]),
    db.query(`SELECT article_id, SUM(qty_base)::int AS qty_base FROM picks WHERE company_id=$1 AND status IN ('offen','gepackt') GROUP BY article_id`, [id]),
  ]);
  return {
    articles: articles.rows, locations: locations.rows, staff: staff.rows, purchaseOrders: pos.rows, receipts: receipts.rows,
    picks: picks.rows, deliveryNotes: dns.rows, stock: stock.rows, moves: moves.rows, reserved: reserved.rows,
  };
}

module.exports = {
  whNo, fmtQty, addArticle, addLocation, addStaff, addPurchaseOrder, setOrderArticle,
  receive, allocate, confirmPick, createDeliveryNote, handOver, confirmDelivery, overview,
};
