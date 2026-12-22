'use strict';
// Aufträge aus dem Warenwirtschaftsprogramm einlesen. Jeder Auftrag gelingt ganz oder gar nicht;
// ein Fehler in einem Auftrag hält die anderen nicht auf. Der Probelauf (dryRun) nutzt denselben Weg und nimmt alles zurück.
const ops = require('./ops');
const { UserError } = ops;
const { parseCsv, parseNumber } = require('./csv');

const MAX_ROWS = 2000;

async function importOrders(c, ctx, { csv, dryRun }) {
  const co = ctx.company;
  dryRun = dryRun === true || dryRun === 'true' || dryRun === 1;
  if (/[\ufffd\u0000]/.test(String(csv ?? ''))) throw new UserError('Die Datei enthält unlesbare Zeichen. Bitte als CSV in UTF-8 speichern.');
  const [header, ...rows] = parseCsv(csv);
  if (!header) throw new UserError('Die Datei ist leer.');
  const names = header.cells.map(x => x.toLowerCase());
  const col = Object.fromEntries(['bestellnummer', 'kunde', 'artikel', 'menge', 'preis'].map(n => [n, names.indexOf(n)]));
  const missing = ['bestellnummer', 'kunde', 'artikel', 'menge'].filter(n => col[n] < 0);
  if (missing.length) throw new UserError(`In der Kopfzeile fehlt: ${missing.join(', ')}. Erwartet werden bestellnummer; kunde; artikel; menge; preis (optional).`);
  if (!rows.length) throw new UserError('Die Datei enthält keine Bestellzeilen.');
  if (rows.length > MAX_ROWS) throw new UserError(`Höchstens ${MAX_ROWS.toLocaleString('de-DE')} Zeilen je Datei. Diese hat ${rows.length.toLocaleString('de-DE')}.`);

  const customers = (await c.query('SELECT id, no, name FROM customers WHERE company_id=$1 AND NOT anonymized', [co.id])).rows;
  const articles = new Map((await c.query('SELECT id, sku FROM articles WHERE company_id=$1', [co.id])).rows.map(a => [a.sku.toUpperCase(), a]));
  const byNo = new Map(customers.map(k => [k.no.toLowerCase(), k])), byName = new Map();
  for (const k of customers) byName.set(k.name, [...(byName.get(k.name) || []), k]);

  const groups = new Map();
  for (const r of rows) {
    const get = n => (col[n] < 0 ? '' : r.cells[col[n]] || '');
    const ref = get('bestellnummer'), who = get('kunde'), sku = get('artikel');
    const hits = byNo.has(who.toLowerCase()) ? [byNo.get(who.toLowerCase())] : byName.get(who) || [];
    const key = JSON.stringify([ref.toLowerCase(), hits.length === 1 ? hits[0].id : who.toLowerCase()]);
    if (!groups.has(key)) {
      const errors = [];
      if (!ref) errors.push(`Zeile ${r.line}: Bestellnummer fehlt.`);
      if (ref.length > 80) errors.push(`Zeile ${r.line}: Die Bestellnummer ist zu lang.`);
      if (!hits.length) errors.push(`Zeile ${r.line}: Kunde „${who}“ gibt es nicht.`);
      if (hits.length > 1) errors.push(`Zeile ${r.line}: Kunde „${who}“ gibt es mehrfach. Bitte die Kundennummer verwenden.`);
      groups.set(key, { ref, customer: hits.length === 1 ? hits[0] : null, who, count: 0, lines: [], errors });
    }
    const g = groups.get(key), at = m => g.errors.push(`Zeile ${r.line}: ${m}.`);
    g.count++;
    const art = articles.get(sku.toUpperCase());
    if (!art) at(sku ? `Artikel „${sku}“ gibt es nicht` : 'Artikel fehlt');
    const qty = parseNumber(get('menge')), price = get('preis') ? parseNumber(get('preis')) : { value: null };
    if (qty.error) at(`Menge ${qty.error}`);
    else if (!Number.isInteger(qty.value) || qty.value < 1) at('Die Menge muss eine ganze Zahl ab 1 sein');
    if (price.error) at(`Preis ${price.error}`);
    else if (price.value !== null && Math.abs(ops.r2(price.value) - price.value) > 1e-9) at('Der Preis hat mehr als zwei Nachkommastellen');
    g.lines.push({ article_id: art ? art.id : null, qty: qty.value, price: price.value });
  }

  const orders = [];
  let created = 0;
  for (const g of groups.values()) {
    const o = { ref: g.ref, customer: g.customer ? `${g.customer.no} · ${g.customer.name}` : g.who, lines: g.count, action: 'neu', errors: g.errors };
    orders.push(o);
    if (g.ref && g.customer) {
      const ex = (await c.query(`SELECT no FROM documents WHERE company_id=$1 AND customer_id=$2 AND type='Auftrag' AND status<>'storniert' AND lower(customer_ref)=lower($3)`, [co.id, g.customer.id, g.ref])).rows[0];
      if (ex) { Object.assign(o, { action: 'schon da', order_no: ex.no, errors: [] }); continue; }
    }
    if (g.errors.length) { o.action = 'fehler'; continue; }
    await c.query('SAVEPOINT auftrag');
    try {
      const r = await ops.createOrder(c, ctx, { customerId: g.customer.id, ref: g.ref, lines: g.lines }, { quiet: true });
      if (r.repeated) Object.assign(o, { action: 'schon da', order_no: r.order.no });
      else if (!dryRun) { o.order_no = r.order.no; created++; }
      if (dryRun) await c.query('ROLLBACK TO SAVEPOINT auftrag');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      await c.query('ROLLBACK TO SAVEPOINT auftrag');
      o.action = 'fehler'; o.errors.push(e.message);
    }
    await c.query('RELEASE SAVEPOINT auftrag');
  }
  if (created) {
    const text = `${created} Aufträge aus Datei eingelesen (${orders.filter(o => o.action === 'schon da').length} schon da, ${orders.filter(o => o.action === 'fehler').length} mit Fehler)`;
    await ops.audit(c, ctx, text);
    await ops.log(c, ctx, null, text, true);
  }
  return { orders, created };
}

module.exports = { importOrders };
