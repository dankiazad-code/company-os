'use strict';
// Lager und Versand. Jede Bestandsänderung ist genau eine Zeile in stock_moves mit eindeutigem Bezug,
// deshalb ändert ein wiederholter Klick (zweimal buchen, Nachdruck, doppelte Übergabe) den Bestand nicht.
const ops = require('./ops');
const { UserError, str, audit, log } = ops;

const int = (v, name, min = 1, max = 1e6) => {
  const n = Number(v);
  if (n > max) throw new UserError(`${name}: höchstens ${max.toLocaleString('de-DE')}.`);
  if (!Number.isInteger(n) || n < min) throw new UserError(`${name}: bitte eine ganze Zahl ab ${min} eingeben.`);
  return n;
};
const dateOrNull = v => {
  const s = str(v, 10);
  if (!s) return null;
  const d = new Date(s);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(d) || d.toISOString().slice(0, 10) !== s) throw new UserError('Datum bitte im Format JJJJ-MM-TT.');
  return s;
};

// Belegnummern. Standard: WE-2026-001 usw. Musterfirma: DEMO-WE-01, DEMO-PL-01, DEMO-LS-3001, DEMO-BE-1001, DEMO-AU-01.
const MUSTER = { WE: n => `DEMO-WE-${String(n).padStart(2, '0')}`, PL: n => `DEMO-PL-${String(n).padStart(2, '0')}`, LS: n => `DEMO-LS-${3000 + n}`, BE: n => `DEMO-BE-${1000 + n}`, AU: n => `DEMO-AU-${String(n).padStart(2, '0')}` };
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

// Bestand je Artikel, Platz und Charge, kürzestes MHD zuerst. qty = liegt dort, free = davon weder reserviert noch für einen Kunden gepackt.
// Frühere Buchungen konnten eine Charge überziehen, weil immer die älteste eingetragen wurde. Ein solches Minus
// wird mit den übrigen Chargen desselben Platzes verrechnet, damit nie mehr verteilt wird, als wirklich dort liegt.
// Eine einzige Abfrage für Bestand und Reservierung, damit beides denselben Stand zeigt.
async function lots(c, coId, articleIds = null, { raw = false } = {}) {
  const rows = (await c.query(
    `SELECT x.article_id, x.loc AS location_id, x.batch, x.best_before, l.code, l.kind, SUM(x.q)::int AS qty, SUM(x.q - x.r)::int AS free,
            COALESCE(x.best_before < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS expired
       FROM (SELECT article_id, to_loc AS loc, batch, best_before, qty_base AS q, 0 AS r FROM stock_moves WHERE company_id=$1 AND to_loc IS NOT NULL
             UNION ALL SELECT article_id, from_loc, batch, best_before, -qty_base, 0 FROM stock_moves WHERE company_id=$1 AND from_loc IS NOT NULL
             UNION ALL SELECT pl.article_id, pl.from_loc, pl.batch, pl.best_before, 0, pl.qty_base FROM pick_lines pl JOIN picks p ON p.id=pl.pick_id
                        WHERE pl.company_id=$1 AND p.status='offen'
             UNION ALL SELECT pl.article_id, p.to_loc, pl.batch, pl.best_before, 0, pl.qty_base FROM pick_lines pl JOIN picks p ON p.id=pl.pick_id
                        WHERE pl.company_id=$1 AND p.status='gepackt') x
       JOIN locations l ON l.id=x.loc
      WHERE $2::uuid[] IS NULL OR x.article_id = ANY($2::uuid[])
      GROUP BY x.article_id, x.loc, x.batch, x.best_before, l.code, l.kind
      ORDER BY x.best_before NULLS LAST, l.code, x.batch`, [coId, articleIds])).rows;
  if (raw) return rows;
  for (const key of ['qty', 'free']) {
    const debt = new Map(), place = r => r.article_id + r.location_id;
    for (const r of rows) if (r[key] < 0) { debt.set(place(r), (debt.get(place(r)) || 0) - r[key]); r[key] = 0; }
    for (const r of rows) { const n = Math.min(r[key], debt.get(place(r)) || 0); if (n > 0) { r[key] -= n; debt.set(place(r), debt.get(place(r)) - n); } }
  }
  return rows;
}
const day = d => (d ? new Date(d).getTime() : 0);
const sameLot = (l, x, loc) => l.article_id === x.article_id && l.location_id === loc && l.batch === x.batch && day(l.best_before) === day(x.best_before);

// Entnahmezeilen mit Artikel und Platz, wie sie auch Belege und Oberfläche brauchen
async function pickLines(c, coId, pickId = null) {
  return (await c.query(
    `SELECT pl.*, a.sku, a.name, a.unit, a.per_unit, a.base_unit, l.code AS from_code
       FROM pick_lines pl JOIN articles a ON a.id=pl.article_id JOIN locations l ON l.id=pl.from_loc
      WHERE pl.company_id=$1 AND ($2::uuid IS NULL OR pl.pick_id=$2) ORDER BY pl.pick_id, pl.pos`, [coId, pickId])).rows;
}
// „4 Kartons = 48 Gläser DEMO-OL-01, 2 Sack DEMO-BU-01“; full nennt zusätzlich Platz und Charge (Änderungsprotokoll)
function linesTxt(lines, full = false) {
  if (full) return lines.map(l => `${fmtQty(l, l.qty_base)} ${l.sku} von ${l.from_code}${l.batch ? `, Charge ${l.batch}` : ''}`).join('; ');
  const by = new Map();
  for (const l of lines) by.set(l.sku, { l, n: (by.get(l.sku)?.n || 0) + l.qty_base });
  const all = [...by.values()].map(({ l, n }) => `${fmtQty(l, n)} ${l.sku}`);
  return all.slice(0, 3).join(', ') + (all.length > 3 ? ` und ${all.length - 3} weitere Artikel` : '');
}
// Artikel in fester Reihenfolge sperren: gleichzeitige Zuteilungen nehmen nie denselben Bestand und blockieren sich nicht gegenseitig.
const lockArticles = (c, ids) => c.query('SELECT id FROM articles WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [ids]);

// Steuersatz eines Artikels; leer = Satz der Firma
const vatOrNull = v => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!(n >= 0 && n <= 30)) throw new UserError('Der Steuersatz muss zwischen 0 und 30 liegen.');
  return n;
};

// ---------- Stammdaten ----------
async function addArticle(c, ctx, f) {
  const co = ctx.company;
  const sku = str(f.sku, 40).toUpperCase(), name = str(f.name, 200);
  if (!sku || !name) throw new UserError('Bitte Artikelnummer und Bezeichnung eingeben.');
  const per = int(f.per_unit || 1, 'Inhalt je Einheit');
  const a = (await c.query(
    `INSERT INTO articles(company_id, sku, name, unit, per_unit, base_unit, track_batch, vat_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (company_id, sku) DO NOTHING RETURNING *`,
    [co.id, sku, name, str(f.unit, 30) || 'Karton', per, str(f.base_unit, 30) || 'Stück', !!f.track_batch, vatOrNull(f.vat_rate)])).rows[0];
  if (!a) throw new UserError(`Artikelnummer ${sku} gibt es schon.`);
  // Artikel erscheint auch in der Preisliste, damit Angebote und Aufträge ihn führen.
  const price = Math.max(0, Number(f.price) || 0);
  const pos = (await c.query('SELECT COALESCE(MAX(position),-1)+1 AS p FROM services WHERE company_id=$1', [co.id])).rows[0].p;
  await c.query('INSERT INTO services(company_id, name, price, unit, position) VALUES ($1,$2,$3,$4,$5)', [co.id, `${sku} · ${name}`, price, a.unit, pos]);
  await audit(c, ctx, `Artikel ${sku} angelegt`);
  return a;
}
async function updateArticle(c, ctx, id, f) {
  const a = await artOf(c, ctx.company, id), rate = vatOrNull(f.vat_rate);
  if (rate === a.vat_rate) return a;
  await c.query('UPDATE articles SET vat_rate=$2 WHERE id=$1', [a.id, rate]);
  await audit(c, ctx, `Artikel ${a.sku}: Steuersatz ${rate === null ? 'wie Firma' : rate + ' %'}`);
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

async function cancelPurchaseOrder(c, ctx, id) {
  const po = await one(c, 'SELECT * FROM purchase_orders WHERE id=$1 AND company_id=$2 FOR UPDATE', [id, ctx.company.id], 'Einkaufsbestellung nicht gefunden.');
  if (po.status === 'storniert') return { repeated: true, message: `${po.no} ist schon storniert.` };
  if (po.status !== 'offen') throw new UserError(`${po.no} ist schon eingegangen und lässt sich nicht mehr stornieren.`, 409);
  await c.query(`UPDATE purchase_orders SET status='storniert' WHERE id=$1`, [po.id]);
  await audit(c, ctx, `Einkaufsbestellung ${po.no} storniert`);
  await log(c, ctx, null, `Einkauf: ${po.no} bei ${po.supplier} storniert`, true);
  return { message: `${po.no} ist storniert. Falls der Lieferant sie schon hat, sag ihm bitte selbst Bescheid.` };
}

// Kundenauftrag mit Artikel verknüpfen (Lieferhinweis optional)
async function setOrderArticle(c, ctx, orderId, f) {
  const co = ctx.company;
  const d = await ops.getDoc(c, co.id, orderId, true);
  if (d.type !== 'Auftrag') throw new UserError('Nur Aufträge können geliefert werden.');
  const pick = (await c.query('SELECT 1 FROM picks WHERE order_id=$1', [d.id])).rows.length;
  if (f.article_id !== undefined) {
    if (pick) throw new UserError('Die Ware ist schon zugeteilt. Der Artikel lässt sich nicht mehr ändern.', 409);
    if (d.status !== 'in Arbeit') throw new UserError('Der Auftrag ist schon abgeschlossen. Der Artikel lässt sich nicht mehr ändern.', 409);
    const a = f.article_id ? await artOf(c, co, f.article_id) : null;
    const lines = await ops.linesOf(c, d.id);
    const line = f.line_id ? lines.find(l => l.id === f.line_id) : lines.length === 1 ? lines[0] : null;
    if (!line) throw new UserError('Bitte die Position auswählen, zu der der Artikel gehört.');
    if (line.article_id && !a) throw new UserError('Lagerware bleibt Lagerware. Bitte einen anderen Artikel wählen oder den Auftrag stornieren.', 409);
    if (a && !Number.isInteger(line.qty)) throw new UserError(`Die Position hat die Menge ${String(line.qty).replace('.', ',')}. Lagerware geht nur in ganzen Einheiten.`);
    if (line.article_id && a.id !== line.article_id) { line.service = `${a.sku} · ${a.name}`; line.unit = a.unit; } // Belege nennen den richtigen Artikel
    line.article_id = a ? a.id : null;
    line.vat_rate = ops.rateFor(co, a);
    await c.query('UPDATE document_lines SET article_id=$2, vat_rate=$3, service=$4, unit=$5 WHERE id=$1', [line.id, line.article_id, line.vat_rate, line.service, line.unit]);
    const h = ops.head(lines);
    await c.query('UPDATE documents SET article_id=$2, vat_rate=$3, vat=$4, gross=$5, service=$6, unit=$7 WHERE id=$1', [d.id, h.article_id, h.vat_rate, h.vat, h.gross, h.service, h.unit]);
  }
  if (f.ship_hint !== undefined) await c.query('UPDATE documents SET ship_hint=$2 WHERE id=$1', [d.id, str(f.ship_hint, 300)]);
  await audit(c, ctx, `Lieferangaben zu Auftrag ${d.no} geändert`);
}

// ---------- 2 + 3 · Wareneingang und Einlagerung ----------
async function receive(c, ctx, poId, f) {
  const co = ctx.company;
  const po = await one(c, 'SELECT * FROM purchase_orders WHERE id=$1 AND company_id=$2 FOR UPDATE', [poId, co.id], 'Einkaufsbestellung nicht gefunden.');
  if (po.status === 'storniert') throw new UserError(`${po.no} ist storniert. Dazu kann kein Eingang gebucht werden.`, 409);
  const done = (await c.query('SELECT * FROM receipts WHERE po_id=$1', [po.id])).rows[0];
  if (done) return { receipt: done, repeated: true, message: `Eingang ${done.no} ist bereits gebucht. Der Bestand bleibt unverändert.` };
  const a = await artOf(c, co, po.article_id);
  const loc = await locOf(c, co, f.location_id);
  await require('./regal').assertNotRented(c, co.id, loc);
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
// Verteilt jede Lagerposition auf echte Chargen: kürzestes MHD zuerst, über mehrere Plätze, abgelaufene Ware nie.
async function plan(c, co, wanted, from) {
  const free = (await lots(c, co.id, wanted.map(w => w.a.id))).filter(l => (from ? l.location_id === from.id : l.kind === 'lager'));
  const out = [], short = new Map();
  for (const { line, a, qty } of wanted) {
    let need = qty;
    for (const l of free) {
      if (!need) break;
      if (l.article_id !== a.id || l.expired) continue;
      const n = Math.min(need, Math.floor(l.free / a.per_unit)); // nur volle Einheiten
      if (n < 1) continue;
      l.free -= n * a.per_unit; need -= n;
      out.push({ line_id: line.id, article_id: a.id, qty_units: n, qty_base: n * a.per_unit, from_loc: l.location_id, batch: l.batch, best_before: l.best_before });
    }
    if (need) short.set(a.id, { a, n: (short.get(a.id)?.n || 0) + need });
  }
  if (short.size) {
    const txt = [...short.values()].map(({ a, n }) => `${a.sku} ${a.name}: es fehlen ${fmtQty(a, n * a.per_unit)}${free.some(l => l.article_id === a.id && l.expired && l.free > 0) ? ' (abgelaufene Ware wird nicht zugeteilt)' : ''}`);
    throw new UserError(`Nicht genug freie Ware${from ? ` auf ${from.code}` : ''}. ${txt.join('; ')}. Es wurde nichts reserviert.`, 409);
  }
  return out;
}
// Zeilen, deren Charge nicht (mehr) in der nötigen Menge dort liegt oder abgelaufen ist
async function brokenLines(c, co, lines) {
  const stock = await lots(c, co.id, lines.map(l => l.article_id));
  return lines.filter(l => {
    const lot = stock.find(x => sameLot(x, l, l.from_loc));
    const need = lines.filter(x => sameLot({ ...x, location_id: x.from_loc }, l, l.from_loc)).reduce((n, x) => n + x.qty_base, 0);
    return !lot || lot.expired || lot.qty < need;
  });
}

async function allocate(c, ctx, orderId, f) {
  const co = ctx.company;
  const d = await ops.getDoc(c, co.id, orderId, true);
  if (d.type !== 'Auftrag') throw new UserError('Ware kann nur einem Auftrag zugeteilt werden.');
  if (d.status === 'storniert') throw new UserError('Der Auftrag ist storniert.');
  const existing = (await c.query('SELECT * FROM picks WHERE order_id=$1 FOR UPDATE', [d.id])).rows[0];
  const wanted = [];
  for (const line of (await ops.linesOf(c, d.id)).filter(l => l.article_id)) {
    if (!Number.isInteger(line.qty) || line.qty < 1) throw new UserError(`Die Menge zu „${line.service}“ muss eine ganze Zahl von Einheiten sein.`);
    wanted.push({ line, a: await artOf(c, co, line.article_id), qty: line.qty });
  }
  if (!wanted.length) throw new UserError('Dem Auftrag ist noch kein Lagerartikel zugeordnet.');
  await lockArticles(c, wanted.map(w => w.a.id));
  if (existing) {
    const again = { pick: existing, repeated: true, message: `Für ${d.no} ist die Ware schon zugeteilt (${existing.no}). Nichts doppelt reserviert.` };
    if (existing.status !== 'offen' || !(await brokenLines(c, co, await pickLines(c, co.id, existing.id))).length) return again;
    await c.query('DELETE FROM pick_lines WHERE pick_id=$1', [existing.id]); // Charge fehlt oder ist abgelaufen: neu verteilen
  }
  const from = f.from_loc ? await locOf(c, co, f.from_loc) : null;
  const to = await locOf(c, co, existing ? existing.to_loc : f.to_loc || null);
  if (from && from.kind !== 'lager') throw new UserError(`${from.code} ist kein Lagerplatz. Von dort kann nichts zugeteilt werden.`);
  if (!existing && to.kind !== 'versand') throw new UserError(`${to.code} ist kein Bereitstellplatz für den Versand.`);
  const rows = await plan(c, co, wanted, from);
  if (rows.some(r => r.from_loc === to.id)) throw new UserError('Quelle und Ziel müssen verschiedene Plätze sein.');
  const r0 = rows[0], sum = k => rows.reduce((n, r) => n + r[k], 0);
  const p = existing
    ? (await c.query('UPDATE picks SET article_id=$2, qty_units=$3, qty_base=$4, from_loc=$5, batch=$6, best_before=$7 WHERE id=$1 RETURNING *',
      [existing.id, r0.article_id, sum('qty_units'), sum('qty_base'), r0.from_loc, r0.batch, r0.best_before])).rows[0]
    : (await c.query(
      `INSERT INTO picks(company_id, no, order_id, article_id, qty_units, qty_base, from_loc, to_loc, batch, best_before, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [co.id, await whNo(c, co, 'PL'), d.id, r0.article_id, sum('qty_units'), sum('qty_base'), r0.from_loc, to.id, r0.batch, r0.best_before, ctx.user ? ctx.user.id : null])).rows[0];
  for (const [i, r] of rows.entries()) {
    await c.query(`INSERT INTO pick_lines(company_id, pick_id, pos, line_id, article_id, qty_units, qty_base, from_loc, batch, best_before) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [co.id, p.id, i + 1, r.line_id, r.article_id, r.qty_units, r.qty_base, r.from_loc, r.batch, r.best_before]);
  }
  p.lines = await pickLines(c, co.id, p.id);
  const cu = await ops.getCustomer(c, co.id, d.customer_id);
  await audit(c, ctx, `Entnahmeauftrag ${p.no} zu ${d.no}${existing ? ' neu verteilt' : ''}: ${linesTxt(p.lines, true)} nach ${to.code} reserviert`);
  await log(c, ctx, null, `${d.no} für ${cu.name}: ${linesTxt(p.lines)} reserviert, Entnahmeauftrag ${p.no} liegt bereit`, true);
  return { pick: p, repeated: false, message: `Entnahmeauftrag ${p.no}${existing ? ' neu verteilt' : ''}: ${linesTxt(p.lines)} für ${d.no} reserviert.` };
}

// ---------- 5 · Entnehmen, prüfen, packen ----------
async function confirmPick(c, ctx, pickId, f) {
  const co = ctx.company;
  const p = await one(c, 'SELECT * FROM picks WHERE id=$1 AND company_id=$2 FOR UPDATE', [pickId, co.id], 'Entnahmeauftrag nicht gefunden.');
  if (p.status !== 'offen') return { pick: p, repeated: true, message: `${p.no} ist schon gepackt. Der Bestand bleibt unverändert.` };
  const person = await staffOf(c, co, f.staff_id, 'Entnahme');
  if (!person) throw new UserError('Bitte auswählen, wer entnommen und gepackt hat.');
  if (Number(f.qty_units) !== p.qty_units) throw new UserError(`Bitte die entnommene Menge bestätigen: ${p.qty_units} laut Entnahmeauftrag.`);
  const to = await locOf(c, co, p.to_loc);
  const lines = await pickLines(c, co.id, p.id);
  await lockArticles(c, lines.map(l => l.article_id));
  const broken = await brokenLines(c, co, lines);
  if (broken.length) throw new UserError(`${broken.map(l => `${l.sku}${l.batch ? ` Charge ${l.batch}` : ''} auf ${l.from_code}`).join('; ')}: nicht in der nötigen Menge vorhanden oder abgelaufen. Bitte die Ware für den Auftrag neu zuteilen.`, 409);
  for (const l of lines) {
    await c.query(`INSERT INTO stock_moves(company_id, article_id, from_loc, to_loc, qty_base, kind, ref, line_no, batch, best_before, staff_id, user_id) VALUES ($1,$2,$3,$4,$5,'entnahme',$6,$7,$8,$9,$10,$11)`,
      [co.id, l.article_id, l.from_loc, to.id, l.qty_base, p.no, l.pos, l.batch, l.best_before, person.id, ctx.user ? ctx.user.id : null]);
  }
  await c.query(`UPDATE picks SET status='gepackt', picker_id=$2, picked_at=now() WHERE id=$1`, [p.id, person.id]);
  const d = await ops.getDoc(c, co.id, p.order_id);
  await audit(c, ctx, `Entnahme ${p.no} bestätigt: ${linesTxt(lines, true)} nach ${to.code} durch ${person.name}`);
  await log(c, ctx, null, `${person.name} hat für ${d.no} ${linesTxt(lines)} entnommen, geprüft, gepackt und auf ${to.code} bereitgestellt`, true);
  return { repeated: false, message: `Gepackt: ${linesTxt(lines)} stehen auf ${to.code} bereit.` };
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
  const lines = await pickLines(c, co.id, p.id);
  const stock = await lots(c, co.id, lines.map(l => l.article_id));
  for (const l of lines) {
    const lot = stock.find(x => sameLot(x, l, p.to_loc));
    if (!lot || lot.qty < l.qty_base) throw new UserError(`Am Versandplatz liegt weniger ${l.sku}${l.batch ? ` Charge ${l.batch}` : ''} als auf dem Lieferschein. Bitte prüfen.`, 409);
    lot.qty -= l.qty_base;
    await c.query(`INSERT INTO stock_moves(company_id, article_id, from_loc, qty_base, kind, ref, line_no, batch, best_before, staff_id, user_id) VALUES ($1,$2,$3,$4,'ausgang',$5,$6,$7,$8,$9,$10)`,
      [co.id, l.article_id, p.to_loc, l.qty_base, dn.no, l.pos, l.batch, l.best_before, person.id, ctx.user ? ctx.user.id : null]);
  }
  await c.query(`UPDATE delivery_notes SET handed_at=now(), handed_by=$2, driver=$3, carrier=$4, tour=$5 WHERE id=$1`, [dn.id, person.id, driver, carrier, tour]);
  await c.query(`UPDATE picks SET status='versendet' WHERE id=$1`, [p.id]);
  const d = await ops.getDoc(c, co.id, dn.order_id);
  await audit(c, ctx, `Warenausgang ${dn.no}: ${dn.packages} Packstücke von ${person.name} an ${driver}${carrier ? ' (' + carrier + ')' : ''}, Tour ${tour}`);
  await log(c, ctx, null, `${d.no} ist unterwegs: ${person.name} hat ${dn.packages} Packstücke mit ${dn.no} an ${driver}${carrier ? ' (' + carrier + ')' : ''} übergeben, Tour ${tour}`, true);
  return { repeated: false, message: `Übergeben: ${d.no} ist mit ${driver} unterwegs.` };
}

// ---------- 8 · Zustellung bestätigen ----------
// at: Zeitpunkt am Handy bei nachgereichten Zustellungen; er steht als Lieferdatum auf der Rechnung
async function confirmDelivery(c, ctx, dnId, f, at = null) {
  const co = ctx.company;
  const dn = await one(c, 'SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2 FOR UPDATE', [dnId, co.id], 'Lieferschein nicht gefunden.');
  if (dn.delivered_at) return { repeated: true, message: `${dn.no} ist bereits als zugestellt bestätigt.` };
  if (!dn.handed_at) throw new UserError('Erst übergeben, dann zustellen.', 409);
  const rb = str(f.received_by, 120);
  if (!rb) throw new UserError('Bitte eingeben, wer die Ware beim Kunden angenommen hat.');
  const lines = await pickLines(c, co.id, dn.pick_id);
  if (f.lines !== undefined && f.lines !== null && !Array.isArray(f.lines)) throw new UserError('Die Angaben zu Bruch und Fehlmenge sind ungültig.');
  const seen = new Set();
  for (const x of f.lines || []) {
    const l = lines.find(y => y.id === (x && x.pick_line_id));
    if (!l || seen.has(l.id)) throw new UserError('Die Position gehört nicht zu diesem Lieferschein oder kommt doppelt vor.');
    seen.add(l.id);
    l.damaged_units = int(x.damaged || 0, `${l.sku} Bruch`, 0);
    l.missing_units = int(x.missing || 0, `${l.sku} Fehlmenge`, 0);
    if (l.damaged_units + l.missing_units > l.qty_units) throw new UserError(`${l.sku}: Bruch und Fehlmenge zusammen sind mehr als geliefert (${l.qty_units}).`);
    await c.query('UPDATE pick_lines SET damaged_units=$2, missing_units=$3 WHERE id=$1', [l.id, l.damaged_units, l.missing_units]);
  }
  const bad = lines.filter(l => l.damaged_units + l.missing_units > 0);
  const devTxt = bad.map(l => `${l.sku}${l.batch ? ` Charge ${l.batch}` : ''}: ${[l.damaged_units && `${l.damaged_units} Bruch`, l.missing_units && `${l.missing_units} fehlt`].filter(Boolean).join(', ')}`).join('; ');
  await c.query('UPDATE delivery_notes SET delivered_at=GREATEST(COALESCE($5::timestamptz, now()), handed_at), received_by=$2, deviation=$3, deviation_note=$4 WHERE id=$1', [dn.id, rb, bad.length ? 'offen' : '', str(f.note, 1000), at]);
  const d = await ops.getDoc(c, co.id, dn.order_id);
  await audit(c, ctx, `Zustellung ${dn.no} bestätigt${bad.length ? `, Abweichung: ${devTxt}` : ''}`);
  await log(c, ctx, null, `${d.no} zugestellt: Der Kunde hat die Ware laut ${dn.no} angenommen${bad.length ? `. Abweichung zu klären: ${devTxt}` : ''}`, true);
  const bill = bad.length ? '' : await ops.invoiceDelivered(c, ctx, d.id);
  return { repeated: false, deviation: bad.length ? 'offen' : '', message: bad.length ? `${d.no} ist zugestellt. Die Abweichung muss das Büro klären, bevor eine Rechnung entsteht.` : `${d.no} ist als zugestellt bestätigt.${bill ? ' ' + bill : ''}` };
}

// Büro klärt Bruch oder Fehlmenge; erst danach ist die Rechnung möglich
async function clearDeviation(c, ctx, dnId, f) {
  const co = ctx.company;
  const dn = await one(c, 'SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2 FOR UPDATE', [dnId, co.id], 'Lieferschein nicht gefunden.');
  if (dn.deviation === 'geklaert') return { repeated: true, message: `Die Abweichung zu ${dn.no} ist schon geklärt.` };
  if (dn.deviation !== 'offen') throw new UserError(`Zu ${dn.no} gibt es keine offene Abweichung.`, 409);
  const note = str(f.note, 1000);
  if (!note) throw new UserError('Bitte kurz notieren, wie die Abweichung geklärt wurde.');
  await c.query(`UPDATE delivery_notes SET deviation='geklaert', deviation_note=$2, cleared_by=$3, cleared_at=now() WHERE id=$1`,
    [dn.id, [dn.deviation_note, `Geklärt: ${note}`].filter(Boolean).join('\n'), ctx.user ? ctx.user.id : null]);
  await audit(c, ctx, `Abweichung zu ${dn.no} geklärt`);
  await log(c, ctx, null, `Abweichung zu ${dn.no} geklärt. Die Rechnung ist jetzt möglich`, true);
  const bill = await ops.invoiceDelivered(c, ctx, dn.order_id);
  return { repeated: false, message: `Abweichung zu ${dn.no} ist geklärt. ${bill || 'Die Rechnung ist jetzt möglich.'}` };
}

// ---------- Rückruf: woher kam eine Charge, wer hat sie bekommen, was liegt noch da ----------
async function traceBatch(db, co, batchIn) {
  const batch = str(batchIn, 40);
  if (!batch) throw new UserError('Bitte eine Charge eingeben.');
  const received = (await db.query(
    `SELECT r.no, r.batch, po.supplier, r.supplier_doc, r.article_id, a.sku || ' · ' || a.name AS article, r.qty_units AS qty, a.unit, r.created_at AS date, r.best_before
       FROM receipts r JOIN purchase_orders po ON po.id=r.po_id JOIN articles a ON a.id=r.article_id
      WHERE r.company_id=$1 AND lower(r.batch)=lower($2) ORDER BY r.created_at`, [co.id, batch])).rows;
  const shipped = (await db.query(
    `SELECT cu.name AS customer, cu.no AS customer_no, cu.phone, cu.email, d.no AS order_no, d.customer_ref, dn.no AS dn_no, dn.handed_at AS date, pl.article_id,
            a.sku || ' · ' || a.name AS article, a.unit, SUM(pl.qty_units)::int AS units,
            CASE WHEN dn.delivered_at IS NOT NULL THEN SUM(pl.qty_units - pl.damaged_units - pl.missing_units)::int END AS accepted,
            SUM(pl.damaged_units)::int AS damaged, SUM(pl.missing_units)::int AS missing
       FROM pick_lines pl JOIN delivery_notes dn ON dn.pick_id=pl.pick_id JOIN documents d ON d.id=dn.order_id
       JOIN customers cu ON cu.id=d.customer_id JOIN articles a ON a.id=pl.article_id
      WHERE pl.company_id=$1 AND lower(pl.batch)=lower($2) AND dn.handed_at IS NOT NULL
      GROUP BY cu.id, d.id, dn.id, a.id, pl.article_id ORDER BY dn.handed_at, dn.no`, [co.id, batch])).rows;
  const written_off = (await db.query(
    `SELECT m.ref AS no, m.created_at AS date, m.reason, m.article_id, a.sku || ' · ' || a.name AS article, a.unit, (m.qty_base / a.per_unit)::int AS units, s.name AS staff
       FROM stock_moves m JOIN articles a ON a.id=m.article_id LEFT JOIN staff s ON s.id=m.staff_id
      WHERE m.company_id=$1 AND m.kind='ausbuchung' AND lower(m.batch)=lower($2) ORDER BY m.created_at`, [co.id, batch])).rows;
  if (!received.length && !shipped.length) throw new UserError(`Die Charge ${batch} ist nicht bekannt. Bitte die Schreibweise prüfen.`, 404);
  const ids = [...new Set([...received, ...shipped].map(r => r.article_id))];
  const arts = new Map((await db.query('SELECT * FROM articles WHERE id = ANY($1::uuid[])', [ids])).rows.map(a => [a.id, a]));
  const stock = await lots(db, co.id, ids);
  const on_hand = stock.filter(l => l.batch.toLowerCase() === batch.toLowerCase() && l.qty > 0).map(l => {
    const a = arts.get(l.article_id);
    return { location: l.code, units: l.qty / a.per_unit, unit: a.unit, article: `${a.sku} · ${a.name}`, best_before: l.best_before };
  });
  // Ältere Buchungen können eine Charge überzogen haben; dann ist die Zuordnung zu Kunden nicht sicher.
  const off = [...new Set((await lots(db, co.id, ids, { raw: true })).filter(l => l.qty < 0).map(l => arts.get(l.article_id).sku))];
  return { batch: (received[0] || {}).batch || batch, received, shipped, on_hand, written_off,
    warning: off.length ? `Achtung: Bei ${off.join(', ')} wurde früher mehr aus einer Charge gebucht, als eingegangen war. Bitte bei einem Rückruf auch die Empfänger der anderen Chargen dieses Artikels prüfen.` : '' };
}
const csvDay = d => (d ? ops.fmtD(d) : '');
function traceCsv(t) {
  const rows = [['Art', 'Charge', 'Beleg', 'Auftrag', 'Bestellnummer', 'Lieferant/Kunde/Platz', 'Telefon', 'E-Mail', 'Artikel', 'Datum', 'MHD', 'Menge', 'angenommen', 'Bruch', 'fehlt']];
  for (const r of t.received) rows.push(['Eingang', t.batch, r.no, '', '', r.supplier, '', '', r.article, csvDay(r.date), csvDay(r.best_before), r.qty, '', '', '']);
  for (const r of t.shipped) rows.push(['Ausgeliefert', t.batch, r.dn_no, r.order_no, r.customer_ref, r.customer, r.phone, r.email, r.article, csvDay(r.date), '', r.units, r.accepted ?? 'noch nicht bestätigt', r.damaged, r.missing]);
  for (const r of t.on_hand) rows.push(['Bestand', t.batch, '', '', '', r.location, '', '', r.article, '', csvDay(r.best_before), r.units, '', '', '']);
  for (const r of t.written_off) rows.push(['Ausgebucht', t.batch, r.no, '', '', r.reason, '', '', r.article, csvDay(r.date), '', r.units, '', '', '']);
  if (t.warning) rows.push(['Hinweis', t.warning]);
  return rows;
}

// Geprüfte Mengen für das Rechnungsprogramm: nur zugestellt und ohne offene Abweichung
async function checkedRows(db, co) {
  const r = (await db.query(
    `SELECT dn.no, d.no AS order_no, d.customer_ref, cu.name AS customer, a.sku, pl.*
       FROM pick_lines pl JOIN delivery_notes dn ON dn.pick_id=pl.pick_id JOIN documents d ON d.id=dn.order_id
       JOIN customers cu ON cu.id=d.customer_id JOIN articles a ON a.id=pl.article_id
      WHERE pl.company_id=$1 AND dn.delivered_at IS NOT NULL AND dn.deviation <> 'offen' ORDER BY dn.created_at, dn.no, pl.pos`, [co.id])).rows;
  return [['Lieferschein', 'Auftrag', 'Bestellnummer', 'Kunde', 'Artikel', 'geliefert', 'angenommen', 'Bruch', 'fehlt', 'Charge', 'MHD'],
    ...r.map(l => [l.no, l.order_no, l.customer_ref, l.customer, l.sku, l.qty_units, l.qty_units - l.damaged_units - l.missing_units, l.damaged_units, l.missing_units, l.batch, csvDay(l.best_before)])];
}

// ---------- Übersicht für die Oberfläche ----------
async function overview(db, co) {
  const id = co.id;
  const [articles, locations, staff, pos, receipts, picks, dns, stock, moves, reserved, lines, batches] = await Promise.all([
    db.query('SELECT * FROM articles WHERE company_id=$1 ORDER BY sku', [id]),
    db.query('SELECT * FROM locations WHERE company_id=$1 ORDER BY kind, code', [id]),
    db.query('SELECT * FROM staff WHERE company_id=$1 AND active ORDER BY created_at', [id]),
    db.query('SELECT * FROM purchase_orders WHERE company_id=$1 ORDER BY created_at DESC, no', [id]),
    db.query('SELECT * FROM receipts WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query('SELECT * FROM picks WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    db.query('SELECT dn.*, u.name AS cleared_by_name FROM delivery_notes dn LEFT JOIN users u ON u.id=dn.cleared_by WHERE dn.company_id=$1 ORDER BY dn.created_at DESC', [id]),
    db.query(`SELECT article_id, loc AS location_id, SUM(q)::int AS qty_base FROM (
                SELECT article_id, to_loc AS loc, qty_base AS q FROM stock_moves WHERE company_id=$1 AND to_loc IS NOT NULL
                UNION ALL SELECT article_id, from_loc, -qty_base FROM stock_moves WHERE company_id=$1 AND from_loc IS NOT NULL) x
              GROUP BY article_id, loc`, [id]),
    db.query('SELECT * FROM stock_moves WHERE company_id=$1 ORDER BY created_at DESC, id DESC LIMIT 200', [id]),
    db.query(`SELECT pl.article_id, SUM(pl.qty_base)::int AS qty_base FROM pick_lines pl JOIN picks p ON p.id=pl.pick_id WHERE pl.company_id=$1 AND p.status IN ('offen','gepackt') GROUP BY pl.article_id`, [id]),
    pickLines(db, id),
    lots(db, id),
  ]);
  return {
    articles: articles.rows, locations: locations.rows, staff: staff.rows, purchaseOrders: pos.rows, receipts: receipts.rows,
    picks: picks.rows, deliveryNotes: dns.rows, stock: stock.rows, moves: moves.rows, reserved: reserved.rows,
    pickLines: lines,
    stockBatches: batches.filter(b => b.qty > 0).map(b => ({ article_id: b.article_id, location_id: b.location_id, batch: b.batch, best_before: b.best_before, qty_base: b.qty, free_base: b.free, expired: b.expired })),
  };
}

module.exports = {
  int, lots, lockArticles, whNo, fmtQty, addArticle, updateArticle, addLocation, addStaff, addPurchaseOrder, cancelPurchaseOrder, setOrderArticle,
  receive, allocate, confirmPick, createDeliveryNote, handOver, confirmDelivery, clearDeviation,
  pickLines, traceBatch, traceCsv, checkedRows, overview,
};
