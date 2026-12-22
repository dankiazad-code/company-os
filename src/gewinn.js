'use strict';
// Gewinn-Auswertung nach Kunden und Produkten, nur für den Inhaber.
// Umsatz = Nettobeträge aller Rechnungen und Stornos im Zeitraum (nach Belegdatum, unabhängig von der Zahlung).
// Kosten = Menge × Einkaufspreis, der bei der Lieferung galt. Bruch und Fehlmenge stehen nicht auf der Rechnung,
// kosten aber den Einkaufspreis und zählen deshalb als Verlust. Ohne Einkaufspreis wird nie ein Gewinn behauptet.
const ops = require('./ops');
const { parseNumber } = require('./csv');
const { UserError, r2, str } = ops;

const PERIODS = {
  monat: ["date_trunc('month', h)", "date_trunc('month', h) + interval '1 month'"],
  vormonat: ["date_trunc('month', h) - interval '1 month'", "date_trunc('month', h)"],
  jahr: ["date_trunc('year', h)", "date_trunc('year', h) + interval '1 year'"],
  vorjahr: ["date_trunc('year', h) - interval '1 year'", "date_trunc('year', h)"],
  '12monate': ["date_trunc('month', h) - interval '11 months'", "date_trunc('month', h) + interval '1 month'"],
  alles: ["'-infinity'::timestamp", "'infinity'::timestamp"],
};
const TZ = "AT TIME ZONE 'Europe/Berlin'";

// Miete für Regalplätze heißt jeden Monat anders. Sie zählt als ein Produkt, und weil dafür nichts eingekauft wird,
// kostet sie 0, solange der Inhaber keinen eigenen Wert einträgt.
const RENT = 'Regalplatz-Miete';
const isRent = id => `EXISTS (SELECT 1 FROM rental_charges rc WHERE rc.document_id = ${id})`;

// Nur die Rolle Inhaber. Auch der Plattform-Administrator sieht die Zahlen einer fremden Firma nicht.
const mayRead = req => req.role === 'owner' && !req.user.is_demo_visitor && !req.company.demo_expires_at;

// Eine Zeile je Kunde und Produkt. Vor dem ersten eingetragenen Einkaufspreis gilt dieser erste Preis.
async function pairs(c, coId, period) {
  const [from, to] = PERIODS[period];
  return (await c.query(
    `WITH z AS (SELECT ${from} AS von, ${to} AS bis FROM (SELECT now() ${TZ} AS h) t),
     x AS (
       SELECT d.customer_id, l.article_id, CASE WHEN l.article_id IS NOT NULL THEN '' WHEN m.rent THEN '${RENT}' ELSE l.service END AS service, l.qty, l.amount, 0::numeric AS lost, m.rent,
              (COALESCE(o.delivered_at, o.date, d.delivered_at, d.date) ${TZ})::date AS tag
         FROM documents d JOIN document_lines l ON l.document_id = d.id CROSS JOIN z
         LEFT JOIN documents o ON d.type = 'Storno' AND o.company_id = d.company_id AND o.no = d.from_no -- Storno mit den Kosten seiner Rechnung
         CROSS JOIN LATERAL (SELECT ${isRent('COALESCE(o.id, d.id)')} AS rent) m
        WHERE d.company_id = $1 AND d.type IN ('Rechnung','Storno') AND d.date ${TZ} >= z.von AND d.date ${TZ} < z.bis
       UNION ALL
       SELECT d.customer_id, pl.article_id, '', 0, 0, pl.damaged_units + pl.missing_units, false, (dn.delivered_at ${TZ})::date
         FROM pick_lines pl JOIN delivery_notes dn ON dn.pick_id = pl.pick_id JOIN documents d ON d.id = dn.order_id CROSS JOIN z
        WHERE pl.company_id = $1 AND pl.damaged_units + pl.missing_units > 0 AND dn.delivered_at ${TZ} >= z.von AND dn.delivered_at ${TZ} < z.bis)
     SELECT x.customer_id, x.article_id, x.service, cu.no AS customer_no, cu.name AS customer, a.sku, COALESCE(a.sku || ' · ' || a.name, x.service) AS item,
            SUM(x.qty) AS qty, SUM(x.amount) AS revenue, SUM(x.lost) AS lost_units, bool_and(p.price IS NOT NULL OR x.rent) AS known,
            COALESCE(SUM(round(x.qty * p.price, 2)), 0) AS cost, COALESCE(SUM(round(x.lost * p.price, 2)), 0) AS loss
       FROM x JOIN customers cu ON cu.id = x.customer_id LEFT JOIN articles a ON a.id = x.article_id
       LEFT JOIN LATERAL (
         SELECT cp.price FROM cost_prices cp
          WHERE cp.company_id = $1 AND CASE WHEN x.article_id IS NULL THEN cp.service = x.service ELSE cp.article_id = x.article_id END
          ORDER BY cp.valid_from <= x.tag DESC, CASE WHEN cp.valid_from <= x.tag THEN cp.valid_from END DESC, cp.valid_from LIMIT 1) p ON true
      GROUP BY x.customer_id, x.article_id, x.service, cu.no, cu.name, a.sku, a.name`, [coId])).rows;
}

// unknown = Umsatz, zu dem der Einkaufspreis fehlt. Gewinn und Marge beziehen sich nur auf den übrigen Umsatz.
function sum(rows) {
  const t = { revenue: 0, unknown: 0, cost: 0, loss: 0, complete: true };
  let known = false;
  for (const r of rows) {
    t.revenue += r.revenue;
    if (r.known) { known = true; t.cost += r.cost; t.loss += r.loss; } else { t.unknown += r.revenue; t.complete = false; }
  }
  for (const k of ['revenue', 'unknown', 'cost', 'loss']) t[k] = r2(t[k]);
  const base = r2(t.revenue - t.unknown);
  t.profit = known ? r2(base - t.cost - t.loss) : null;
  t.margin = known && base > 0 ? Math.round(t.profit / base * 1000) / 10 : null;
  return t;
}
const rank = (a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity) || b.revenue - a.revenue || a.name.localeCompare(b.name, 'de');
function group(rows, key, head) {
  const by = new Map();
  for (const r of rows) { const k = key(r); by.set(k, [...(by.get(k) || []), r]); }
  return [...by.values()].map(rs => ({ ...head(rs[0]), qty: r2(rs.reduce((n, r) => n + r.qty, 0)), ...sum(rs) })).sort(rank);
}
const itemKey = r => r.article_id || `s:${r.service}`;

async function report(c, co, period) {
  if (!Object.hasOwn(PERIODS, period)) throw new UserError('Unbekannter Zeitraum.');
  const rows = await pairs(c, co.id, period);
  const item = r => ({ id: itemKey(r), name: r.item }), customer = r => ({ id: r.customer_id, no: r.customer_no, name: r.customer });
  const parts = (list, key, by, head) => list.map(g => ({ ...g, parts: group(rows.filter(r => key(r) === g.id), by, head) }));
  return {
    period, total: sum(rows),
    customers: parts(group(rows, r => r.customer_id, customer), r => r.customer_id, itemKey, item),
    items: parts(group(rows, itemKey, item), itemKey, r => r.customer_id, customer),
  };
}

// Alles, was verkauft wird oder wurde, mit heute gültigem Einkaufspreis und Verlauf
async function prices(c, co) {
  const [list, hist] = await Promise.all([
    c.query(
      `SELECT a.id AS article_id, '' AS service, a.sku || ' · ' || a.name AS name, a.unit,
              (SELECT s.price FROM services s WHERE s.company_id = $1 AND starts_with(s.name, a.sku || ' ·') ORDER BY s.position LIMIT 1) AS sale
         FROM articles a WHERE a.company_id = $1
       UNION ALL
       SELECT NULL, n.name, n.name, MAX(n.unit), MAX(n.price) FROM (
         SELECT s.name, s.unit, s.price FROM services s WHERE s.company_id = $1 AND NOT EXISTS (SELECT 1 FROM articles a WHERE a.company_id = $1 AND (a.sku = s.name OR starts_with(s.name, a.sku || ' ·')))
         UNION ALL SELECT CASE WHEN ${isRent('d.id')} THEN '${RENT}' ELSE l.service END, l.unit, NULL FROM document_lines l JOIN documents d ON d.id = l.document_id WHERE l.company_id = $1 AND l.article_id IS NULL AND d.type = 'Rechnung') n
        GROUP BY n.name ORDER BY name`, [co.id]),
    c.query(`SELECT id, article_id, service, to_char(valid_from, 'YYYY-MM-DD') AS valid_from, price, valid_from <= (now() ${TZ})::date AS started
               FROM cost_prices WHERE company_id = $1 ORDER BY valid_from DESC`, [co.id]),
  ]);
  return list.rows.map(x => {
    const history = hist.rows.filter(h => (x.article_id ? h.article_id === x.article_id : !h.article_id && h.service === x.service));
    const cur = history.find(h => h.started) || history[history.length - 1];
    return { ...x, cost: cur ? cur.price : null, history: history.map(({ id, valid_from, price }) => ({ id, valid_from, price })) };
  });
}

// Das Protokoll nennt nie den Betrag: Es ist auch für den Plattform-Administrator sichtbar.
async function savePrices(c, ctx, f) {
  const list = Array.isArray(f.prices) ? f.prices : [], day = str(f.valid_from, 10), d = new Date(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(d) || d.toISOString().slice(0, 10) !== day) throw new UserError('Bitte angeben, ab welchem Tag die Preise gelten.');
  if (!list.length) throw new UserError('Es wurde kein Einkaufspreis geändert.');
  if (list.length > 2000) throw new UserError('Höchstens 2.000 Preise auf einmal.');
  const names = [];
  for (const x of list) {
    const service = x?.article_id ? '' : str(x?.service, 300);
    const a = x?.article_id ? (await c.query('SELECT id, sku FROM articles WHERE id::text=$1 AND company_id=$2', [String(x.article_id), ctx.company.id])).rows[0] : null;
    if (x?.article_id ? !a : !service) throw new UserError('Artikel oder Leistung nicht gefunden.', 404);
    const label = a ? a.sku : service, n = parseNumber(x.price);
    if (n.error) throw new UserError(`${label}: ${n.error}.`);
    if (n.value > 1e7) throw new UserError(`${label}: Der Einkaufspreis ist zu groß.`);
    await c.query(
      `INSERT INTO cost_prices(company_id, article_id, service, valid_from, price, created_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT ${a ? '(company_id, article_id, valid_from) WHERE article_id IS NOT NULL' : '(company_id, service, valid_from) WHERE article_id IS NULL'}
       DO UPDATE SET price = EXCLUDED.price, created_by = EXCLUDED.created_by, created_at = now()`,
      [ctx.company.id, a ? a.id : null, service, day, n.value, ctx.user ? ctx.user.id : null]);
    names.push(label);
  }
  await ops.audit(c, ctx, `Einkaufspreis gespeichert für ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` und ${names.length - 5} weitere` : ''}, gilt ab ${ops.fmtD(day)}`);
  return { message: names.length === 1 ? 'Einkaufspreis gespeichert.' : `${names.length} Einkaufspreise gespeichert.` };
}
async function deletePrice(c, ctx, id) {
  const r = (await c.query(`DELETE FROM cost_prices cp WHERE cp.id=$1 AND cp.company_id=$2
    RETURNING cp.service, cp.valid_from, (SELECT sku FROM articles a WHERE a.id = cp.article_id) AS sku`, [id, ctx.company.id])).rows[0];
  if (!r) throw new UserError('Preis nicht gefunden.', 404);
  await ops.audit(c, ctx, `Einkaufspreis gelöscht für ${r.sku || r.service}, galt ab ${ops.fmtD(r.valid_from)}`);
  return { message: 'Preis gelöscht.' };
}

function csvRows(rep, what) {
  const f = n => (n === null ? '' : n.toFixed(2).replace('.', ','));
  const kunden = what === 'kunden';
  return [[...(kunden ? ['Kundennr', 'Kunde'] : ['Produkt', 'Menge']), 'Umsatz netto', 'davon ohne Einkaufspreis', 'Einkaufskosten', 'Bruch und Fehlmenge', 'Rohgewinn', 'Marge in %'],
    ...rep[kunden ? 'customers' : 'items'].map(r => [...(kunden ? [r.no, r.name] : [r.name, f(r.qty)]), f(r.revenue), f(r.unknown), f(r.cost), f(r.loss), f(r.profit), r.margin === null ? '' : String(r.margin).replace('.', ',')])];
}

// Hängt die Wege an den Server. guard = Anmeldung und Firma der Sitzung
function routes(app, { guard, wrap, tx, db, ctxOf, sendCsv }) {
  const own = [...guard, (req, res, next) => {
    if (!mayRead(req)) return res.status(403).json({ error: 'Gewinn und Einkaufspreise sieht nur der Inhaber der Firma.' });
    res.set('Cache-Control', 'no-store');
    next();
  }];
  const period = req => String(req.query.zeitraum || '12monate');
  app.get('/api/gewinn', own, wrap(async (req, res) => {
    const [rep, list] = await Promise.all([report(db.pool, req.company, period(req)), prices(db.pool, req.company)]);
    res.json({ ...rep, prices: list });
  }));
  app.get('/api/gewinn.csv', own, wrap(async (req, res) => {
    const what = req.query.art === 'kunden' ? 'kunden' : 'produkte', rep = await report(db.pool, req.company, period(req));
    await tx(c => ops.audit(c, ctxOf(req), `Gewinn-Auswertung heruntergeladen (${what})`));
    sendCsv(res, `Gewinn-${what}-${rep.period}`, csvRows(rep, what));
  }));
  app.put('/api/gewinn/preise', own, wrap(async (req, res) => res.json(await tx(c => savePrices(c, ctxOf(req), req.body || {})))));
  app.delete('/api/gewinn/preise/:id', own, wrap(async (req, res) => res.json(await tx(c => deletePrice(c, ctxOf(req), req.params.id)))));
}

module.exports = { routes, report, prices, savePrices, PERIODS };
