'use strict';
// Demo zum Anklicken. Ein geheimer Link führt ohne Passwort in eine eigene, befristete Musterfirma.
// Dahinter läuft dieselbe Fachlogik wie bei echten Firmen, nur die Startdaten sind erfunden. Erzählt wird
// dieselbe Geschichte wie in der Präsentation „Wo bleibt unsere Ware?“: Bestellung 4711 über 40 Kartons.
const A = require('./auth');
const ops = require('./ops');
const L = require('./lager');
const { UserError } = ops;

const LINK_DAYS = 30, VISIT_DAYS = 7, MAX_VISITS = 40;
const NAME = 'Musterhandel · Demo';
const ORDER_REF = '4711', RECALL_BATCH = 'AJ-0412';
const ORDER_CSV = ['bestellnummer;kunde;artikel;menge', '4711;Musterladen Mitte;OL-01;10', '4711;Musterladen Mitte;AJ-01;18', '4711;Musterladen Mitte;BU-01;12'].join('\n');

// ---------- Startdaten ----------
const iso = d => d.toISOString().slice(0, 10);
const monthEnd = (now, n) => iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n + 1, 0)));
const later = (a, b) => (a > b ? a : b);
// n Werktage zurück, zu einer Uhrzeit am Vormittag
function workday(now, n, h, m) {
  const d = new Date(now);
  while (n > 0) { d.setUTCDate(d.getUTCDate() - 1); if (d.getUTCDay() % 6) n--; }
  d.setUTCHours(h, m, 0, 0);
  return d;
}
// Zeitstempel der eben gebuchten Schritte auf einen früheren Zeitpunkt setzen, damit die Vorgeschichte in der Vergangenheit liegt
const STAMPS = {
  customers: ['created_at', 'updated_at'], purchase_orders: ['created_at'], receipts: ['created_at'], documents: ['created_at', 'date', 'delivered_at', 'paid_at'],
  picks: ['created_at', 'picked_at'], delivery_notes: ['created_at', 'handed_at', 'delivered_at'], stock_moves: ['created_at'], activity_log: ['created_at'], audit_log: ['created_at'],
};
async function stamp(c, co, at) {
  for (const [t, cols] of Object.entries(STAMPS)) for (const k of cols) await c.query(`UPDATE ${t} SET ${k}=$2 WHERE company_id=$1 AND ${k} > now() - interval '1 minute'`, [co.id, at]);
}

async function seed(c, ctx, now = new Date()) {
  const co = ctx.company;
  const art = {};
  for (const [sku, name, per, base, price] of [['OL-01', 'Grüne Oliven im Glas', 12, 'Gläser', 38.4], ['AJ-01', 'Ajvar mild', 12, 'Gläser', 29.4], ['BU-01', 'Bulgur', 10, 'Beutel', 16.5]]) {
    art[sku] = await L.addArticle(c, ctx, { sku, name, unit: 'Karton', per_unit: per, base_unit: base, track_batch: true, price, vat_rate: 7 });
  }
  const loc = {}, team = {};
  for (const [code, name, kind] of [['A-03', 'Halle A, Regal 03', 'lager'], ['B-01', 'Halle B, Regal 01', 'lager'], ['V-01', 'Bereitstellung Versandtor 1', 'versand']]) loc[code] = await L.addLocation(c, ctx, { code, name, kind });
  for (const [name, role] of [['Mira Kaya', 'Wareneingang'], ['Deniz Aras', 'Kommissionierung'], ['Nora Demir', 'Versand']]) team[name] = await L.addStaff(c, ctx, { name, role });
  const cust = {};
  for (const [name, street] of [['Musterladen Mitte', 'Demoplatz 2'], ['Musterladen West', 'Demoweg 4'], ['Musterladen Süd', 'Demoallee 9']]) {
    cust[name] = (await ops.createCustomer(c, ctx, { name, contact: 'Warenannahme', street, zip: '00000', city: 'Musterstadt', source: 'Telefon' })).customer;
  }
  await stamp(c, co, workday(now, 6, 7, 30));

  // Wareneingang: vom Ajvar zwei Chargen, die erste reicht genau bis zur Bestellung 4711
  const first = later('2027-03-31', monthEnd(now, 2)), second = later('2027-09-30', monthEnd(now, 8));
  for (const [i, [sku, supplier, qty, batch, bb, at]] of [
    ['AJ-01', 'Paprikahof Muster', 45, RECALL_BATCH, first, 'B-01'], ['AJ-01', 'Paprikahof Muster', 30, 'AJ-0977', second, 'B-01'],
    ['OL-01', 'Olivenhof Muster', 24, 'OL-2207', later('2028-06-30', monthEnd(now, 16)), 'A-03'], ['BU-01', 'Mühle Muster', 20, 'BU-0310', later('2027-12-31', monthEnd(now, 11)), 'B-01']].entries()) {
    const po = await L.addPurchaseOrder(c, ctx, { article_id: art[sku].id, supplier, qty_units: qty });
    await L.receive(c, ctx, po.id, { location_id: loc[at].id, staff_id: team['Mira Kaya'].id, qty_units: qty, batch, best_before: bb, supplier_doc: `EL-${501 + i}` });
    await stamp(c, co, workday(now, 5, 7, 10 + i * 12));
  }

  // Zwei Märkte haben die Ajvar-Charge schon bekommen
  for (const [i, [name, ref, qty]] of [['Musterladen West', '4688', 20], ['Musterladen Süd', '4695', 14]].entries()) {
    const step = async (h, m, r) => { await stamp(c, co, workday(now, 3 - i, h, m)); return r; };
    const { order } = await step(7, 5, await ops.createOrder(c, ctx, { customerId: cust[name].id, ref, lines: [{ article_id: art['AJ-01'].id, qty }] }));
    const { pick } = await step(7, 20, await L.allocate(c, ctx, order.id, { to_loc: loc['V-01'].id }));
    await step(7, 45, await L.confirmPick(c, ctx, pick.id, { staff_id: team['Deniz Aras'].id, qty_units: qty }));
    const { dn } = await step(7, 52, await L.createDeliveryNote(c, ctx, pick.id, { staff_id: team['Nora Demir'].id }));
    await step(8, 20, await L.handOver(c, ctx, dn.id, { staff_id: team['Nora Demir'].id, driver: 'Sami Aydin', carrier: 'Spedition Muster', tour: `T-0${5 + i}`, packages: qty }));
    await step(10, 40, await L.confirmDelivery(c, ctx, dn.id, { received_by: 'Warenannahme' }));
    await step(11, 5, await ops.docAction(c, ctx, order.id, 'finish'));
  }
  await c.query(`UPDATE documents SET due = date + interval '14 days' WHERE company_id=$1 AND due IS NOT NULL`, [co.id]);
  // Eine Lieferung ist noch unterwegs zum Lager, damit man den Wareneingang selbst buchen kann
  await L.addPurchaseOrder(c, ctx, { article_id: art['OL-01'].id, supplier: 'Olivenhof Muster', qty_units: 24 });
  await stamp(c, co, workday(now, 1, 9, 15));
}

async function newCompany(c, user, ip, linkId) {
  const co = (await c.query(
    `INSERT INTO companies(name, street, zip, city, email, preset, is_demo, setup_done, vat_rate, tax_no, demo_link_id, demo_expires_at)
     VALUES ($1,'Lagerweg 1','00000','Musterstadt','info@musterhandel.example','lebensmittel',true,true,7,'00/000/00000',$2, now() + ($3 || ' days')::interval) RETURNING *`,
    [NAME, linkId, String(VISIT_DAYS)])).rows[0];
  await c.query(`INSERT INTO memberships(user_id, company_id, role) VALUES ($1,$2,'member')`, [user.id, co.id]);
  await seed(c, { company: co, user: null, label: 'Musterdaten', ip: null });
  await ops.audit(c, { company: co, user, ip }, 'Demo gestartet');
  return co;
}

async function dropCompanies(c, ids) {
  if (!ids.length) return 0;
  // nur befristete Musterfirmen, nie eine echte Firma
  const own = (await c.query('SELECT id FROM companies WHERE id = ANY($1::uuid[]) AND demo_expires_at IS NOT NULL FOR UPDATE', [ids])).rows.map(r => r.id);
  await c.query('DELETE FROM documents WHERE company_id = ANY($1::uuid[])', [own]);
  await c.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [own]);
  return own.length;
}
const dropGuests = c => c.query('DELETE FROM users u WHERE u.is_demo_visitor AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=u.id)');

// ---------- Link (nur Administrator) ----------
const linkOf = async c => (await c.query('SELECT * FROM demo_links WHERE expires_at > now() ORDER BY created_at DESC LIMIT 1')).rows[0] || null;
const publicLink = l => (l ? { path: `/demo/${l.key}`, expires_at: l.expires_at, visits: l.visits, last_visit: l.last_visit } : null);

async function switchOn(c, { user, ip }) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('demo-link'))`);
  const ex = await linkOf(c);
  if (ex) return ex;
  const l = (await c.query(`INSERT INTO demo_links(key, expires_at, created_by) VALUES ($1, now() + ($2 || ' days')::interval, $3) RETURNING *`, [A.newToken(), String(LINK_DAYS), user.id])).rows[0];
  await ops.audit(c, { user, ip }, 'Demo-Link eingeschaltet');
  return l;
}
// Ausschalten beendet auch alle laufenden Besuche und löscht deren Daten
async function switchOff(c, { user, ip }) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('demo-link'))`);
  await dropCompanies(c, (await c.query('SELECT id FROM companies WHERE demo_expires_at IS NOT NULL')).rows.map(r => r.id));
  await dropGuests(c);
  await c.query('DELETE FROM demo_links');
  await ops.audit(c, { user, ip }, 'Demo-Link ausgeschaltet, Besucherdaten gelöscht');
}

// ---------- Besuch ----------
const validLink = async (c, key) => (await c.query('SELECT * FROM demo_links WHERE key=$1 AND expires_at > now()', [String(key || '')])).rows[0] || null;

async function startVisit(c, { key, ip }) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('demo-link'))`);
  const link = await validLink(c, key);
  if (!link) throw new UserError('Diese Demo ist nicht mehr freigeschaltet.', 404);
  const n = (await c.query('SELECT count(*)::int AS n FROM companies WHERE demo_link_id=$1', [link.id])).rows[0].n;
  if (n >= MAX_VISITS) throw new UserError('Gerade sind zu viele Demos offen. Bitte später noch einmal versuchen.', 429);
  const user = (await c.query(`INSERT INTO users(email, name, password_hash, must_change_pw, is_demo_visitor) VALUES ($1,'Gast','-',false,true) RETURNING *`,
    [`gast-${A.newToken().slice(0, 12).toLowerCase()}@demo.invalid`])).rows[0]; // Passwort-Hash „-“ passt auf kein Passwort
  const co = await newCompany(c, user, ip, link.id);
  await c.query('UPDATE demo_links SET visits=visits+1, last_visit=now() WHERE id=$1', [link.id]);
  return { user, company: co };
}
// Von vorn: neue Musterfirma, die alte verschwindet
async function restartVisit(c, { user, company, ip }) {
  await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [user.id]);
  const old = (await c.query('SELECT demo_link_id FROM companies WHERE id=$1 AND demo_expires_at IS NOT NULL', [company.id])).rows[0];
  if (!old) throw new UserError('Bitte die Seite neu laden.', 409);
  const co = await newCompany(c, user, ip, old.demo_link_id);
  await c.query('UPDATE sessions SET company_id=$2 WHERE user_id=$1', [user.id, co.id]);
  await dropCompanies(c, [company.id]);
  return co;
}
async function endVisit(c, user) {
  await dropCompanies(c, (await c.query('SELECT company_id FROM memberships WHERE user_id=$1', [user.id])).rows.map(r => r.company_id));
  await c.query('DELETE FROM users WHERE id=$1 AND is_demo_visitor', [user.id]);
}
// Hintergrund: abgelaufene Besuche und Links löschen
async function cleanUp(c) {
  const n = await dropCompanies(c, (await c.query(
    `SELECT id FROM companies WHERE demo_expires_at < now() OR (demo_expires_at IS NOT NULL AND (demo_link_id IS NULL OR demo_link_id IN (SELECT id FROM demo_links WHERE expires_at < now())))`)).rows.map(r => r.id));
  await dropGuests(c);
  await c.query('DELETE FROM demo_links WHERE expires_at < now()');
  return n;
}

// Was ein Demo-Besucher ändern darf. Alles andere ist gesperrt, auch Funktionen, die später dazukommen.
const ID = '[0-9a-f-]{36}';
const ALLOWED = new RegExp(`^(/auth/logout|/demo-visit(/restart)?|/customers(/${ID})?|/documents(/${ID}/(action|payment))?|/orders(/import)?|/lager/.+)$`);
const mayWrite = path => ALLOWED.test(path);
// Was er lesen darf: nur, was der Rundgang und die freien Bereiche brauchen. Neue Bereiche sind von selbst zu.
const READABLE = new RegExp(`^(/me|/state|/lager(/.+)?|/customers/${ID}/export|/documents/${ID}/dunning|/export/invoices\\.csv)$`);
const mayRead = path => READABLE.test(path);

const tour = { ref: ORDER_REF, batch: RECALL_BATCH, csv: ORDER_CSV };
module.exports = { switchOn, switchOff, linkOf, publicLink, validLink, startVisit, restartVisit, endVisit, cleanUp, mayWrite, mayRead, tour, MAX_VISITS };
