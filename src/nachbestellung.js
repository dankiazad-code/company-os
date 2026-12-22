'use strict';
// Automatische Nachbestellung. Das System schlägt nur vor: Eine Einkaufsbestellung entsteht erst mit der Freigabe
// durch einen Menschen, und an den Lieferanten schickt es von sich aus nie etwas.
const ops = require('./ops');
const L = require('./lager');
const { UserError, str, audit, log } = ops;

const FLOW = 11;
const PAUSE_DAYS = 7;

// Lage je Artikel in Einheiten: frei im Lager (ohne reservierte und abgelaufene Ware), offene Aufträge ohne Zuteilung, erwartete Lieferungen
async function levels(db, coId) {
  const arts = await db.query('SELECT * FROM articles WHERE company_id=$1 ORDER BY sku', [coId]);
  if (!arts.rows.length) return [];
  const lots = await L.lots(db, coId);
  const need = await db.query(
    `SELECT l.article_id, SUM(l.qty)::int AS n FROM document_lines l JOIN documents d ON d.id=l.document_id
      WHERE l.company_id=$1 AND l.article_id IS NOT NULL AND d.type='Auftrag' AND d.status='in Arbeit'
        AND NOT EXISTS (SELECT 1 FROM picks p WHERE p.order_id=d.id) GROUP BY l.article_id`, [coId]);
  const inbound = await db.query(`SELECT article_id, SUM(qty_units)::int AS n FROM purchase_orders WHERE company_id=$1 AND status='offen' GROUP BY article_id`, [coId]);
  const of = (r, id) => r.rows.find(x => x.article_id === id)?.n || 0;
  return arts.rows.map(a => {
    // nur volle Einheiten je Platz und Charge zählen, wie bei der Zuteilung
    const free = lots.filter(l => l.article_id === a.id && l.kind === 'lager' && !l.expired).reduce((n, l) => n + Math.max(0, Math.floor(l.free / a.per_unit)), 0);
    const available = free - of(need, a.id);
    return { id: a.id, sku: a.sku, name: a.name, unit: a.unit, free, need: of(need, a.id), available, inbound: of(inbound, a.id),
      reorder_at: a.reorder_at, reorder_qty: a.reorder_qty, supplier: a.supplier, supplier_email: a.supplier_email, paused_until: a.reorder_pause_until };
  });
}
const openList = async (db, coId) => (await db.query(`SELECT * FROM reorders WHERE company_id=$1 AND status='offen' ORDER BY created_at, id`, [coId])).rows;
const units = (x, n) => `${n} ${x.unit === 'Karton' && n !== 1 ? 'Kartons' : x.unit}`;

// Vorschläge mit dem Bestand abgleichen. Läuft nach jeder Buchung und alle 10 Minuten; beliebig oft ausführbar.
async function check(c, ctx, now = new Date()) {
  const coId = ctx.company.id;
  const any = await c.query(`SELECT 1 FROM articles WHERE company_id=$1 AND reorder_at IS NOT NULL UNION ALL SELECT 1 FROM reorders WHERE company_id=$1 AND status='offen' LIMIT 1`, [coId]);
  if (!any.rows.length || !await ops.flowOn(c, coId, FLOW)) return 0;
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('nachbestellung' || $1::text, 0))`, [coId]); // eine Prüfung je Firma zur selben Zeit
  const auto = { ...ctx, user: null, label: 'Automatik' };
  const open = new Map((await openList(c, coId)).map(r => [r.article_id, r]));
  let n = 0;
  for (const x of await levels(c, coId)) {
    const r = open.get(x.id), cover = x.available + x.inbound;
    if (x.reorder_at === null || cover > x.reorder_at) {
      if (r) {
        await c.query(`UPDATE reorders SET status='entfallen', decided_at=now() WHERE id=$1`, [r.id]);
        await log(c, auto, FLOW, `Bestellvorschlag für ${x.sku} entfällt: Es ist wieder genug da oder unterwegs`);
      }
      continue;
    }
    // so viele übliche Bestellmengen, bis der Meldebestand wieder überschritten ist
    const qty = Math.min(1e6, Math.ceil((x.reorder_at + 1 - cover) / x.reorder_qty) * x.reorder_qty);
    if (r) {
      if (r.qty_units !== qty || r.supplier !== x.supplier) await c.query('UPDATE reorders SET qty_units=$2, supplier=$3 WHERE id=$1', [r.id, qty, x.supplier]);
      continue;
    }
    if (x.paused_until && new Date(x.paused_until) > now) continue;
    await c.query('INSERT INTO reorders(company_id, article_id, qty_units, supplier) VALUES ($1,$2,$3,$4)', [coId, x.id, qty, x.supplier]);
    await log(c, auto, FLOW, `${x.sku} ${x.name} wird knapp (verfügbar ${units(x, x.available)}): ${units(x, qty)} bei ${x.supplier} vorgeschlagen, wartet auf Freigabe`);
    n++;
  }
  return n;
}

const pause = (c, articleId) => c.query(`UPDATE articles SET reorder_pause_until=now() + make_interval(days => $2) WHERE id=$1`, [articleId, PAUSE_DAYS]);

async function setRule(c, ctx, articleId, f) {
  const a = (await c.query('SELECT * FROM articles WHERE id=$1 AND company_id=$2 FOR NO KEY UPDATE', [articleId, ctx.company.id])).rows[0];
  if (!a) throw new UserError('Artikel nicht gefunden.', 404);
  if (f.off) {
    await c.query('UPDATE articles SET reorder_at=NULL, reorder_qty=NULL, reorder_pause_until=NULL WHERE id=$1', [a.id]);
    await audit(c, ctx, `Automatische Nachbestellung für ${a.sku} ausgeschaltet`);
    return { message: `${a.sku} wird nicht mehr automatisch vorgeschlagen.` };
  }
  const at = L.int(f.reorder_at === '' ? NaN : f.reorder_at, 'Nachbestellen ab', 0), qty = L.int(f.reorder_qty, 'Bestellmenge');
  const supplier = str(f.supplier, 200), email = str(f.supplier_email, 200);
  if (!supplier) throw new UserError('Bitte den Lieferanten eingeben.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Die E-Mail-Adresse des Lieferanten sieht nicht richtig aus.');
  await c.query('UPDATE articles SET reorder_at=$2, reorder_qty=$3, supplier=$4, supplier_email=$5, reorder_pause_until=NULL WHERE id=$1', [a.id, at, qty, supplier, email]);
  await audit(c, ctx, `Nachbestellung für ${a.sku}: ab ${at} ${a.unit} jeweils ${qty} bei ${supplier}`);
  return { message: `Gespeichert: Ab ${units(a, at)} schlägt das System eine Bestellung für ${a.sku} vor.` };
}

async function lockReorder(c, ctx, id) {
  const r = (await c.query(`SELECT r.*, a.sku, a.unit FROM reorders r JOIN articles a ON a.id=r.article_id WHERE r.id=$1 AND r.company_id=$2 FOR UPDATE OF r`, [id, ctx.company.id])).rows[0];
  if (!r) throw new UserError('Bestellvorschlag nicht gefunden.', 404);
  return r;
}
async function release(c, ctx, id, f) {
  const r = await lockReorder(c, ctx, id);
  if (r.status !== 'offen') {
    const po = r.po_id && (await c.query('SELECT * FROM purchase_orders WHERE id=$1', [r.po_id])).rows[0];
    if (!po) throw new UserError('Dieser Vorschlag ist nicht mehr offen. Es wurde nichts bestellt.', 409);
    return { po, repeated: true, message: `Schon freigegeben als ${po.no}. Es wurde nichts doppelt bestellt.` };
  }
  const po = await L.addPurchaseOrder(c, ctx, { article_id: r.article_id, qty_units: f.qty_units ?? r.qty_units, supplier: f.supplier ?? r.supplier, expected: f.expected });
  await c.query(`UPDATE reorders SET status='bestellt', po_id=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [r.id, po.id, ctx.user ? ctx.user.id : null]);
  if (po.qty_units < r.qty_units) await pause(c, r.article_id); // bewusst weniger bestellt: nicht sofort den Rest vorschlagen
  return { po, repeated: false, message: `${po.no} über ${po.qty_units} ${r.sku} ist angelegt. An den Lieferanten geht sie erst, wenn du sie ihm schickst.` };
}
async function reject(c, ctx, id) {
  const r = await lockReorder(c, ctx, id);
  if (r.status !== 'offen') return { repeated: true, message: 'Dieser Vorschlag ist nicht mehr offen.' };
  await c.query(`UPDATE reorders SET status='abgelehnt', decided_by=$2, decided_at=now() WHERE id=$1`, [r.id, ctx.user ? ctx.user.id : null]);
  await pause(c, r.article_id);
  await audit(c, ctx, `Bestellvorschlag für ${r.sku} abgelehnt`);
  await log(c, ctx, null, `Bestellvorschlag für ${r.sku} abgelehnt, ${PAUSE_DAYS} Tage kein neuer Vorschlag`, true);
  return { message: `In Ordnung. Für ${r.sku} kommt ${PAUSE_DAYS} Tage lang kein neuer Vorschlag.` };
}

module.exports = { FLOW, levels, openList, check, setRule, release, reject };
