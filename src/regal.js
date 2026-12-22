'use strict';
// Vermietete Regalplätze: Verträge, Belegung, Kündigung und Monatsmiete.
// Die Miete wird je Kalendermonat im Voraus fällig. Das System schlägt sie vor, die Rechnung entsteht erst nach Freigabe.
const ops = require('./ops');
const { queueMail } = require('./mail');
const { UserError, DAY, r2, eur, str, log, audit } = ops;

// ---------- Kalendertage als „JJJJ-MM-TT“ (Zeichenketten lassen sich direkt vergleichen) ----------
const today = (now = new Date()) => now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const ym = s => [Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1];
const monthStart = (s, add = 0) => { const [y, m] = ym(s); return iso(y, m + add, 1); };
const monthEnd = (s, add = 0) => { const [y, m] = ym(s); return iso(y, m + add + 1, 0); };
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
const de = s => s.split('-').reverse().join('.');
const monthName = s => new Date(s).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const max = (a, b) => (a > b ? a : b), min = (a, b) => (a < b ? a : b);
function dateOf(v, name) {
  const s = str(v, 10), d = new Date(s);
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(s) || isNaN(d) || d.toISOString().slice(0, 10) !== s) throw new UserError(`${name}: bitte ein gültiges Datum eingeben.`);
  return s;
}
const plural = n => `${n} ${n === 1 ? 'Platz' : 'Plätze'}`;
const codes = list => list.slice(0, 12).join(', ') + (list.length > 12 ? ` und ${list.length - 12} weitere` : '');

// ---------- Lesen ----------
const SPACES = `SELECT s.id, s.rental_id, s.location_id, s.price, s.start_date::text, s.end_date::text, s.bill_from::text, l.code
  FROM rental_spaces s JOIN locations l ON l.id=s.location_id`;

// Verträge mit Plätzen und dem, was bis einschließlich des laufenden Monats noch nicht berechnet ist
async function load(c, companyId, now = new Date(), rentalId = null) {
  const args = [companyId, rentalId];
  const rentals = (await c.query(`SELECT r.*, cu.name AS customer, cu.no AS customer_no FROM rentals r JOIN customers cu ON cu.id=r.customer_id
    WHERE r.company_id=$1 AND ($2::uuid IS NULL OR r.id=$2) ORDER BY r.no DESC`, args)).rows;
  if (!rentals.length) return [];
  const spaces = (await c.query(`${SPACES} WHERE s.company_id=$1 AND ($2::uuid IS NULL OR s.rental_id=$2) ORDER BY l.code, s.start_date`, args)).rows;
  const charges = (await c.query(`SELECT x.space_id, x.from_date::text, x.to_date::text, d.id AS document_id, d.no FROM rental_charges x
      JOIN documents d ON d.id=x.document_id JOIN rental_spaces s ON s.id=x.space_id
     WHERE x.company_id=$1 AND ($2::uuid IS NULL OR s.rental_id=$2) AND d.status<>'storniert'`, args)).rows;
  const paid = new Map();
  for (const x of charges) (paid.get(x.space_id) || paid.set(x.space_id, []).get(x.space_id)).push(x);
  const t = today(now), byId = new Map(rentals.map(r => [r.id, r]));
  for (const r of rentals) { r.spaces = []; r.due = []; }
  for (const s of spaces) {
    const r = byId.get(s.rental_id), mine = paid.get(s.id) || [];
    s.billed_to = mine.reduce((m, x) => (x.to_date > m ? x.to_date : m), '') || null;
    s.billed_no = mine.find(x => x.to_date === s.billed_to)?.no || null;
    s.state = s.start_date > t ? 'kommt' : s.end_date && s.end_date < t ? 'beendet' : 'läuft';
    r.spaces.push(s);
    if (s.start_date <= t) r.due.push(...openMonths(s, mine, t));
  }
  for (const r of rentals) {
    r.due_net = r2(r.due.reduce((n, x) => n + x.price, 0));
    r.state = r.spaces.some(s => s.state === 'läuft') ? 'läuft' : r.spaces.some(s => s.state === 'kommt') ? 'kommt' : 'beendet';
    // spätester letzter Miettag, falls kein Platz unbefristet ist
    r.end_date = r.spaces.every(s => s.end_date) ? r.spaces.reduce((m, s) => max(m, s.end_date), '') : null;
  }
  return rentals;
}
// Offene Kalendermonate eines Platzes; angebrochene Monate zählen nach Tagen
function openMonths(s, charged, t) {
  const out = [];
  for (let m = monthStart(s.bill_from); m <= t; m = monthStart(m, 1)) {
    const last = monthEnd(m), from = max(s.bill_from, m), to = s.end_date ? min(s.end_date, last) : last;
    if (from > to) break;
    if (charged.some(x => x.from_date.slice(0, 7) === m.slice(0, 7))) continue;
    const n = days(from, to), all = days(m, last);
    out.push({ space_id: s.id, code: s.code, month: m, from, to, days: n, of: all, price: n === all ? s.price : r2(s.price * n / all) });
  }
  return out;
}
// Rechnungszeilen: gleiche Zeiträume und Preise stehen zusammen in einer Zeile
function lines(r) {
  const by = new Map();
  for (const x of r.due) { const k = [x.from, x.to, x.price].join('|'); (by.get(k) || by.set(k, []).get(k)).push(x); }
  return [...by.values()].sort((a, b) => (a[0].from < b[0].from ? -1 : a[0].from > b[0].from ? 1 : 0)).map(g => {
    const x = g[0], part = x.days === x.of ? '' : ` (${de(x.from)} bis ${de(x.to)}, ${x.days} von ${x.of} Tagen)`;
    return { article_id: null, unit: 'Platz', qty: g.length, price: x.price, vat_rate: r.vat_rate,
      service: `Regalplatz-Miete ${monthName(x.month)}${part}: ${codes(g.map(y => y.code))}${r.vat_rate === 0 ? ', steuerfrei nach § 4 Nr. 12 UStG' : ''}` };
  });
}

const OWN = `SELECT loc AS id, SUM(q)::int AS qty FROM (SELECT to_loc AS loc, article_id, qty_base AS q FROM stock_moves WHERE company_id=$1 AND to_loc IS NOT NULL
  UNION ALL SELECT from_loc, article_id, -qty_base FROM stock_moves WHERE company_id=$1 AND from_loc IS NOT NULL) x GROUP BY loc HAVING SUM(q) > 0`;

// Fällige Miete für das Cockpit
async function dueList(c, companyId, now = new Date()) {
  return (await load(c, companyId, now)).filter(r => r.due.length)
    .map(r => ({ id: r.id, no: r.no, customer_id: r.customer_id, net: r.due_net, months: [...new Set(r.due.map(x => x.month))].sort().map(monthName) }));
}

async function overview(c, company, now = new Date()) {
  const [rentals, locs, own] = await Promise.all([
    load(c, company.id, now),
    c.query(`SELECT id, code, name FROM locations WHERE company_id=$1 AND kind='lager' ORDER BY code`, [company.id]),
    c.query(OWN, [company.id]),
  ]);
  const t = today(now), mine = new Set(own.rows.map(x => x.id)), at = new Map();
  for (const r of rentals) for (const s of r.spaces) if (s.state !== 'beendet') (at.get(s.location_id) || at.set(s.location_id, []).get(s.location_id)).push({ ...s, customer: r.customer });
  const locations = locs.rows.map(l => {
    const all = (at.get(l.id) || []).sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
    const cur = all.find(s => s.state === 'läuft'), next = all.find(s => s.state === 'kommt');
    return { ...l, own: mine.has(l.id), state: cur ? 'vermietet' : mine.has(l.id) ? 'eigen' : next ? 'reserviert' : 'frei',
      customer: (cur || next)?.customer || null, rental_id: (cur || next)?.rental_id || null, from: (cur || next)?.start_date || null, until: cur?.end_date || null,
      next: cur && next ? { customer: next.customer, from: next.start_date } : null };
  });
  const live = rentals.flatMap(r => r.spaces).filter(s => s.state === 'läuft');
  return { today: t, month: monthName(t), locations, rentals, monthly: r2(live.reduce((n, s) => n + s.price, 0)) };
}

// ---------- Plätze ----------
// Viele Plätze auf einmal: „A-“ von 1 bis 20 ergibt A-01 … A-20
async function addLocations(c, ctx, f) {
  const prefix = str(f.prefix, 14).toUpperCase(), a = Number(f.from), b = Number(f.to);
  if (!prefix) throw new UserError('Bitte den Anfang des Kürzels eingeben, z. B. A-.');
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a || b > 9999) throw new UserError('Bitte „von“ und „bis“ als ganze Zahlen eingeben.');
  if (b - a >= 200) throw new UserError('Höchstens 200 Plätze auf einmal.');
  const w = Math.max(2, String(b).length), list = [];
  for (let i = a; i <= b; i++) list.push(prefix + String(i).padStart(w, '0'));
  const r = await c.query(`INSERT INTO locations(company_id, code, name) SELECT $1, x, $3 FROM unnest($2::text[]) x ON CONFLICT (company_id, code) DO NOTHING`, [ctx.company.id, list, str(f.name, 120)]);
  if (!r.rowCount) throw new UserError('Alle diese Plätze gibt es schon.');
  await audit(c, ctx, `${plural(r.rowCount)} angelegt: ${list[0]} bis ${list[list.length - 1]}`);
  const skip = list.length - r.rowCount;
  return { message: `${plural(r.rowCount)} angelegt.${skip ? ` ${skip} gab es schon.` : ''}` };
}

// Eigene Ware darf nicht auf einen Platz, der heute vermietet ist (Wareneingang ruft das auf)
async function assertNotRented(c, companyId, loc) {
  await c.query('SELECT 1 FROM locations WHERE id=$1 FOR SHARE', [loc.id]); // wartet auf einen Vertrag, der gerade gespeichert wird
  const x = (await c.query(`SELECT r.no, cu.name FROM rental_spaces s JOIN rentals r ON r.id=s.rental_id JOIN customers cu ON cu.id=r.customer_id
    WHERE s.company_id=$1 AND s.location_id=$2 AND daterange(s.start_date, s.end_date, '[]') @> $3::date`, [companyId, loc.id, today()])).rows[0];
  if (x) throw new UserError(`Platz ${loc.code} ist an ${x.name} vermietet (${x.no}). Bitte einen anderen Platz wählen.`, 409);
}

// ---------- Verträge ----------
async function lockRental(c, ctx, id) {
  const r = (await c.query('SELECT * FROM rentals WHERE id=$1 AND company_id=$2 FOR UPDATE', [id, ctx.company.id])).rows[0];
  if (!r) throw new UserError('Mietvertrag nicht gefunden.', 404);
  return (await load(c, ctx.company.id, new Date(), r.id))[0];
}
// Der Datenbank-Ausschluss ist die letzte Sicherung; die Meldung nennt den Platz und den anderen Mieter
async function assertFree(c, ctx, locId, code, start, end, self = null) {
  const x = (await c.query(`SELECT cu.name, s.start_date::text AS a, s.end_date::text AS b FROM rental_spaces s JOIN rentals r ON r.id=s.rental_id JOIN customers cu ON cu.id=r.customer_id
    WHERE s.company_id=$1 AND s.location_id=$2 AND s.id IS DISTINCT FROM $5::uuid AND daterange(s.start_date, s.end_date, '[]') && daterange($3::date, $4::date, '[]') ORDER BY s.start_date LIMIT 1`,
  [ctx.company.id, locId, start, end, self])).rows[0];
  if (x) throw new UserError(`Platz ${code} ist ${x.b ? `vom ${de(x.a)} bis ${de(x.b)}` : `ab ${de(x.a)}`} an ${x.name} vermietet.`, 409);
}

async function insertSpaces(c, ctx, r, f) {
  const ids = [...new Set((Array.isArray(f.location_ids) ? f.location_ids : []).map(String))];
  if (!ids.length) throw new UserError('Bitte mindestens einen Platz auswählen.');
  const start = dateOf(f.start_date, 'Mietbeginn'), end = f.end_date ? dateOf(f.end_date, 'Letzter Miettag') : null;
  if (end && end < start) throw new UserError('Der letzte Miettag liegt vor dem Mietbeginn.');
  const billFrom = f.bill_from ? max(dateOf(f.bill_from, 'Abrechnen ab'), start) : start;
  const price = f.price === '' || f.price === null || f.price === undefined ? NaN : r2(f.price);
  if (!(price >= 0 && price <= 1e6)) throw new UserError('Bitte die Miete je Platz und Monat eingeben.');
  const locs = (await c.query(`SELECT * FROM locations WHERE company_id=$1 AND id::text = ANY($2::text[]) ORDER BY code FOR UPDATE`, [ctx.company.id, ids])).rows;
  if (locs.length !== ids.length) throw new UserError('Lagerplatz nicht gefunden.', 404);
  const own = new Set((await c.query(OWN, [ctx.company.id])).rows.map(x => x.id));
  for (const l of locs) {
    if (l.kind !== 'lager') throw new UserError(`${l.code} ist eine Versandfläche und kann nicht vermietet werden.`);
    if (own.has(l.id) && start <= today()) throw new UserError(`Auf ${l.code} liegt noch eigene Ware. Bitte einen freien Platz wählen oder den Mietbeginn in die Zukunft legen.`, 409);
    await assertFree(c, ctx, l.id, l.code, start, end);
    await c.query('INSERT INTO rental_spaces(company_id, rental_id, location_id, price, start_date, end_date, bill_from) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [ctx.company.id, r.id, l.id, price, start, end, billFrom]);
  }
  return { n: locs.length, start, end, price, list: codes(locs.map(l => l.code)) };
}

async function createRental(c, ctx, f) {
  const co = ctx.company, cu = await ops.getCustomer(c, co.id, f.customer_id);
  if (cu.anonymized) throw new UserError('Für anonymisierte Kunden können keine Verträge angelegt werden.');
  const vat = Number(f.vat_rate ?? 19), notice = Number(f.notice_months ?? 1);
  if (!(vat >= 0 && vat <= 30)) throw new UserError('Der Steuersatz muss zwischen 0 und 30 liegen.');
  if (!Number.isInteger(notice) || notice < 0 || notice > 24) throw new UserError('Die Kündigungsfrist muss zwischen 0 und 24 Monaten liegen.');
  const no = await ops.nextNo(c, co.id, 'MV');
  const r = (await c.query('INSERT INTO rentals(company_id, no, customer_id, vat_rate, notice_months, goods, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
    [co.id, no, cu.id, vat, notice, str(f.goods, 200), str(f.note, 1000), ctx.user ? ctx.user.id : null])).rows[0];
  const x = await insertSpaces(c, ctx, r, f);
  await ops.setStage(c, cu, 'Kunde');
  await audit(c, ctx, `Mietvertrag ${no} mit ${cu.no} angelegt: ${x.list}, ${eur(x.price)} je Platz und Monat, ab ${de(x.start)}`);
  await log(c, ctx, null, `${plural(x.n)} ab ${de(x.start)} an ${cu.name} vermietet (${no})`, true);
  return { id: r.id, no, message: `Mietvertrag ${no} ist angelegt.` };
}

async function addSpaces(c, ctx, id, f) {
  const r = await lockRental(c, ctx, id), x = await insertSpaces(c, ctx, r, f);
  await audit(c, ctx, `Mietvertrag ${r.no}: ${x.list} ab ${de(x.start)} dazu, ${eur(x.price)} je Platz und Monat`);
  await log(c, ctx, null, `${r.customer} mietet ${plural(x.n)} dazu, ab ${de(x.start)} (${r.no})`, true);
  return { message: `${plural(x.n)} zu ${r.no} hinzugefügt.` };
}

// Letzten Miettag setzen, für den ganzen Vertrag oder einzelne Plätze. Leeres Datum nimmt eine Kündigung zurück.
async function endSpaces(c, ctx, id, f) {
  const r = await lockRental(c, ctx, id), ids = new Set((Array.isArray(f.space_ids) ? f.space_ids : []).map(String));
  const list = r.spaces.filter(s => ids.has(s.id));
  if (!list.length || list.length !== ids.size) throw new UserError('Bitte mindestens einen Platz auswählen.');
  const end = f.end_date ? dateOf(f.end_date, 'Letzter Miettag') : null;
  for (const s of list) {
    if (s.state === 'beendet') throw new UserError(`Die Miete für ${s.code} ist schon beendet.`, 409);
    if (end && end < s.start_date) throw new UserError(`${s.code}: Der letzte Miettag liegt vor dem Mietbeginn am ${de(s.start_date)}.`);
    if (end && end < s.bill_from) throw new UserError(`${s.code}: Der letzte Miettag liegt vor dem Beginn der Abrechnung am ${de(s.bill_from)}.`);
    if (end && s.billed_to && end < s.billed_to) throw new UserError(`${s.code} ist mit ${s.billed_no} schon bis ${de(s.billed_to)} berechnet. Bitte frühestens diesen Tag wählen oder die Rechnung zuerst stornieren.`, 409);
    // Ein verkürzter und schon berechneter Monat lässt sich nicht nachträglich verlängern
    if (s.billed_to && s.billed_to !== monthEnd(s.billed_to) && (!end || end > s.billed_to)) throw new UserError(`${s.code} ist mit ${s.billed_no} schon bis ${de(s.billed_to)} abgerechnet. Bitte die Rechnung zuerst stornieren oder den Platz neu vermieten.`, 409);
    await c.query('SELECT 1 FROM locations WHERE id=$1 FOR UPDATE', [s.location_id]);
    await assertFree(c, ctx, s.location_id, s.code, s.start_date, end, s.id);
    await c.query('UPDATE rental_spaces SET end_date=$2 WHERE id=$1', [s.id, end]);
  }
  const what = codes(list.map(s => s.code));
  await audit(c, ctx, `Mietvertrag ${r.no}: ${what} ${end ? `endet am ${de(end)}` : 'läuft wieder unbefristet'}`);
  await log(c, ctx, null, `Miete von ${r.customer} für ${what} ${end ? `endet am ${de(end)}` : 'läuft wieder unbefristet'} (${r.no})`, true);
  return { message: end ? `Die Miete für ${what} endet am ${de(end)}.` : `Die Miete für ${what} läuft wieder unbefristet.` };
}

// ---------- Monatsmiete berechnen (nur nach Freigabe) ----------
async function bill(c, ctx, id, now = new Date()) {
  const co = ctx.company;
  if (!(await c.query('SELECT 1 FROM rentals WHERE id=$1 AND company_id=$2 FOR UPDATE', [id, co.id])).rows.length) throw new UserError('Mietvertrag nicht gefunden.', 404);
  const r = (await load(c, co.id, now, id))[0];
  if (!r.due.length) throw new UserError(`Zu ${r.no} ist gerade keine Miete offen.`, 409);
  const cu = await ops.getCustomer(c, co.id, r.customer_id);
  const gaps = co.is_demo ? [] : ops.invoiceGaps(co, cu);
  if (gaps.length) throw new UserError(`Die Rechnung für ${cu.name} ist noch nicht möglich, es fehlt: ${gaps.join(', ')}.`, 409);
  const from = r.due.reduce((m, x) => min(m, x.from), r.due[0].from), to = r.due.reduce((m, x) => max(m, x.to), '');
  const d = await ops.createDoc(c, ctx, 'Rechnung', cu, { lines: lines(r), status: 'offen', from: r.no, at: now, period: `${de(from)} bis ${de(to)}` });
  for (const x of r.due) await c.query('INSERT INTO rental_charges(company_id, space_id, document_id, from_date, to_date) VALUES ($1,$2,$3,$4,$5)', [co.id, x.space_id, d.id, x.from, x.to]);
  let how = '';
  if (cu.email && !cu.anonymized && !ctx.silent) {
    const m = await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: d.id, flow: 15, subject: `Rechnung ${d.no} von ${co.name}`,
      body: ops.docMailBody(co, d, cu, `für Ihre Regalplätze berechnen wir den Zeitraum ${d.period}:`) });
    if (m) how = m.status === 'wartet' ? ', geht per E-Mail raus' : ', E-Mail liegt im Postausgang';
  }
  await audit(c, ctx, `Regalmiete ${r.no} für ${d.period} freigegeben: Rechnung ${d.no}`);
  await log(c, ctx, 15, `Regalmiete ${d.period} an ${cu.name}: Rechnung ${d.no} über ${eur(d.gross)}${how}`, true);
  return { document: d, message: `Rechnung ${d.no} über ${eur(d.gross)} ist erstellt${how}.` };
}

// Zeitregel: einmal je Monat ins Protokoll, dass Miete auf Freigabe wartet
async function noteDue(c, ctx, now) {
  const due = await dueList(c, ctx.company.id, now), m = monthStart(today(now));
  if (!due.length) return 0;
  const hit = await c.query('UPDATE companies SET rent_noted=$2 WHERE id=$1 AND rent_noted IS DISTINCT FROM $2::date RETURNING id', [ctx.company.id, m]);
  if (!hit.rows.length) return 0;
  await log(c, ctx, 15, `Regalmiete ${monthName(m)}: ${due.length} ${due.length === 1 ? 'Rechnung' : 'Rechnungen'} über ${eur(due.reduce((n, x) => n + x.net, 0))} netto vorbereitet, wartet auf Freigabe`);
  return 1;
}

module.exports = { today, monthStart, monthEnd, overview, dueList, addLocations, assertNotRented, createRental, addSpaces, endSpaces, bill, noteDue };
