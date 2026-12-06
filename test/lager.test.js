'use strict';
// Drehbuch „Oliven“ gegen eine echte PostgreSQL-Datenbank, über die HTTP-Schnittstelle wie im Browser.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Musterlauf: Wareneingang bis Zustellung, ohne Doppelbuchung', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0); const B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });

  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const ct = r.headers.get('content-type') || '';
      return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
    };
  };
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });

  // Musterlauf anlegen: Firma, Auftrag und Gast-Zugang in einem Schritt
  const m = (await admin('POST', '/api/admin/musterlauf', {})).body;
  assert.strictEqual(m.orderNo, 'AB-2026-001'.replace('2026', String(new Date().getFullYear())));
  assert.ok(m.tempPassword, 'Startpasswort für den Gast-Zugang');
  // Wiederholen ersetzt die alte Musterfirma, es gibt nie zwei
  const m2 = (await admin('POST', '/api/admin/musterlauf', {})).body;
  assert.ok(m2.replaced && m2.tempPassword);
  const companies = (await admin('GET', '/api/admin/companies')).body.companies.filter(c => c.name === 'Musterhandel West · Demo');
  assert.strictEqual(companies.length, 1);

  // Geschäftsführung meldet sich mit dem Gast-Zugang an (Rolle Mitarbeiter)
  const gf = client();
  await gf('POST', '/api/auth/login', { email: m2.guestEmail, password: m2.tempPassword });
  assert.strictEqual((await gf('POST', '/api/me/password', { current: m2.tempPassword, next: 'GastPasswort1' })).status, 200);
  const st = (await gf('GET', '/api/state')).body;
  assert.strictEqual(st.role, 'member');
  const order = st.documents.find(d => d.type === 'Auftrag');
  assert.strictEqual(+order.qty, 4);
  assert.strictEqual(order.ship_hint, 'Warenannahme Hinterhof');
  assert.ok(order.article_id, 'Auftrag ist mit dem Lagerartikel verknüpft');

  let L = (await gf('GET', '/api/lager')).body;
  const loc = code => L.locations.find(l => l.code === code).id;
  const person = name => L.staff.find(s => s.name === name).id;
  const stockAt = code => (L.stock.find(s => s.location_id === loc(code)) || { qty_base: 0 }).qty_base;
  const reserved = () => L.reserved.reduce((a, r) => a + r.qty_base, 0);
  const reload = async () => { L = (await gf('GET', '/api/lager')).body; };
  const po = L.purchaseOrders[0];
  assert.strictEqual(po.no, 'DEMO-BE-1001');
  assert.strictEqual(stockAt('A-03') + stockAt('V-01'), 0, 'Anfangsbestand null');

  // Zuteilen ohne Ware geht nicht
  assert.strictEqual((await gf('POST', `/api/lager/orders/${order.id}/allocate`, { from_loc: loc('A-03'), to_loc: loc('V-01') })).status, 409);

  // 2 + 3 · Wareneingang auf A-03 (zweimal gesendet)
  const we = { location_id: loc('A-03'), staff_id: person('Mira Kaya'), qty_units: 10, supplier_doc: 'DEMO-EL-01', batch: 'OL-D01', best_before: '2028-12-31' };
  const r1 = (await gf('POST', `/api/lager/purchase-orders/${po.id}/receive`, we)).body;
  const r2 = (await gf('POST', `/api/lager/purchase-orders/${po.id}/receive`, we)).body;
  assert.strictEqual(r1.receipt.no, 'DEMO-WE-01');
  assert.ok(r2.repeated);
  await reload();
  assert.strictEqual(stockAt('A-03'), 120, '120 Gläser, auch nach doppeltem Absenden');

  // 4 · Zuteilen (zweimal)
  const a1 = (await gf('POST', `/api/lager/orders/${order.id}/allocate`, { from_loc: loc('A-03'), to_loc: loc('V-01') })).body;
  const a2 = (await gf('POST', `/api/lager/orders/${order.id}/allocate`, { from_loc: loc('A-03'), to_loc: loc('V-01') })).body;
  assert.ok(a2.repeated);
  await reload();
  assert.strictEqual(stockAt('A-03'), 120); assert.strictEqual(reserved(), 48);
  const pick = a1.pick;

  // 5 · Entnehmen und packen (Menge falsch, dann richtig, dann nochmal)
  assert.strictEqual((await gf('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: person('Deniz Aras'), qty_units: 5 })).status, 400);
  await gf('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: person('Deniz Aras'), qty_units: 4 });
  assert.ok((await gf('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: person('Deniz Aras'), qty_units: 4 })).body.repeated);
  await reload();
  assert.strictEqual(stockAt('A-03'), 72); assert.strictEqual(stockAt('V-01'), 48); assert.strictEqual(reserved(), 48);

  // 6 · Lieferschein (zweimal = dieselbe Nummer)
  const d1 = (await gf('POST', `/api/lager/picks/${pick.id}/delivery-note`, { staff_id: person('Nora Demir') })).body;
  const d2 = (await gf('POST', `/api/lager/picks/${pick.id}/delivery-note`, { staff_id: person('Nora Demir') })).body;
  assert.strictEqual(d1.dn.no, 'DEMO-LS-3001'); assert.strictEqual(d2.dn.no, 'DEMO-LS-3001');
  const ls = (await gf('GET', `/lager/ls/${d1.dn.id}`)).body;
  assert.match(ls, /Lieferschein DEMO-LS-3001/); assert.match(ls, /Warenannahme Hinterhof/); assert.match(ls, /OL-D01/); assert.match(ls, /48 Gläser/);

  // 7 · Übergabe an den Fahrer (zweimal)
  const ho = { staff_id: person('Nora Demir'), driver: 'Sami Aydin', carrier: 'Spedition Musterfahrt · Demo', tour: 'DEMO-T-07', packages: 4 };
  await gf('POST', `/api/lager/delivery-notes/${d1.dn.id}/handover`, ho);
  assert.ok((await gf('POST', `/api/lager/delivery-notes/${d1.dn.id}/handover`, ho)).body.repeated);
  await reload();
  assert.strictEqual(stockAt('A-03'), 72); assert.strictEqual(stockAt('V-01'), 0); assert.strictEqual(reserved(), 0);
  const wa = (await gf('GET', `/lager/wa/${d1.dn.id}`)).body;
  assert.match(wa, /Abholnachweis Tour DEMO-T-07/); assert.match(wa, /Sami Aydin/); assert.match(wa, /6 Kartons · 72 Gläser/);

  // 8 · Zustellung bestätigen
  await gf('POST', `/api/lager/delivery-notes/${d1.dn.id}/delivered`, { received_by: 'Warenannahme Musterladen' });
  await reload();
  assert.ok(L.deliveryNotes[0].delivered_at);
  assert.strictEqual(L.moves.length, 3, 'genau drei Bewegungen: Eingang, Entnahme, Ausgang');

  // Mandantentrennung: eine andere Firma sieht nichts davon
  const other = (await admin('POST', '/api/admin/companies', { name: 'Fremd', ownerName: 'X', ownerEmail: 'x@t.de' })).body;
  const ox = client();
  await ox('POST', '/api/auth/login', { email: 'x@t.de', password: other.tempPassword });
  await ox('POST', '/api/me/password', { current: other.tempPassword, next: 'Fremdes1234' });
  assert.strictEqual((await ox('GET', '/api/lager')).body.articles.length, 0);
  assert.strictEqual((await ox('POST', `/api/lager/delivery-notes/${d1.dn.id}/handover`, ho)).status, 404);
  assert.strictEqual((await ox('GET', `/lager/ls/${d1.dn.id}`)).status, 404);
});
