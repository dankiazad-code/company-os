'use strict';
// Warnung vor ablaufender Ware gegen eine echte PostgreSQL-Datenbank, über die HTTP-Schnittstelle wie im Browser.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Ablaufende Ware: Warnstufen, Gesehen, Ausbuchen', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const { runAllTimedRules } = require('../src/index');
  const srv = app.listen(0); const B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });

  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: r.status, body: await r.json() };
    };
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const fails = (r, status, re) => { assert.strictEqual(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
  const admin = client();
  ok(await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' }));
  const firm = async (name, email) => {
    const pw = ok(await admin('POST', '/api/admin/companies', { name, ownerName: 'Chef', ownerEmail: email })).tempPassword;
    const c = client();
    ok(await c('POST', '/api/auth/login', { email, password: pw }));
    ok(await c('POST', '/api/me/password', { current: pw, next: 'NeuesPasswort1' }));
    return c;
  };
  const o = await firm('Großhandel', 'gh@t.de'), fremd = await firm('Fremd', 'fr@t.de');
  const post = async (url, body = {}) => ok(await o('POST', url, body));
  const list = async () => ok(await o('GET', '/api/state')).expiring;
  const short = async () => (await list()).map(x => [x.batch, x.stage, x.free_base, !!x.seen_at]);
  const notes = async () => ok(await o('GET', '/api/state')).log.filter(l => l.flow === 12).map(l => l.text);
  const { rows: [{ d: today }] } = await db.q(`SELECT to_char(now() AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD') AS d`);
  const inDays = n => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);

  const a01 = (await post('/api/lager/locations', { code: 'A-01' })).id, v01 = (await post('/api/lager/locations', { code: 'V-01', kind: 'versand' })).id;
  const who = (await post('/api/lager/staff', { name: 'Mira' })).id;
  const art = (await post('/api/lager/articles', { sku: 'HU', name: 'Hummus', price: 10, per_unit: 6, base_unit: 'Becher', track_batch: true })).id;
  const cu = (await post('/api/customers', { name: 'Kunde' })).id;
  const stockUp = async (n, batch, days) => {
    const po = await post('/api/lager/purchase-orders', { article_id: art, supplier: 'Feinkost', qty_units: n });
    await post(`/api/lager/purchase-orders/${po.id}/receive`, { location_id: a01, staff_id: who, qty_units: n, batch, best_before: inDays(days) });
  };
  // Tage vergehen lassen: alle Bewegungen und Merkzettel dieser Charge um n Tage näher an den Ablauf
  const pass = async (batch, n) => {
    for (const tab of ['stock_moves', 'expiry_alerts', 'pick_lines', 'receipts']) await db.q(`UPDATE ${tab} SET best_before = best_before - $2::int WHERE batch=$1`, [batch, n]);
    await runAllTimedRules();
  };

  await t.test('Grenzen: 31 Tage still, 30 bald, 7 dringend, am MHD-Tag noch gut, danach abgelaufen', async () => {
    for (const [b, d] of [['D31', 31], ['D30', 30], ['D8', 8], ['D7', 7], ['D0', 0], ['ALT', -1]]) await stockUp(1, b, d);
    assert.deepStrictEqual((await list()).map(x => [x.batch, x.days, x.stage]),
      [['ALT', -1, 'abgelaufen'], ['D0', 0, 'dringend'], ['D7', 7, 'dringend'], ['D8', 8, 'bald'], ['D30', 30, 'bald']]);
    assert.strictEqual((await notes()).length, 5); // je Charge genau eine Meldung
    await runAllTimedRules(); await runAllTimedRules();
    assert.strictEqual((await notes()).length, 5);
    assert.deepStrictEqual(ok(await fremd('GET', '/api/state')).expiring, []);
    for (const tab of ['expiry_alerts', 'stock_moves']) await db.q(`DELETE FROM ${tab}`);
  });

  await t.test('Gesehen gilt nur bis zur nächsten Stufe', async () => {
    await stockUp(10, 'L1', 20);
    const x = { article_id: art, batch: 'L1', best_before: inDays(20) };
    fails(await fremd('POST', '/api/lager/expiry/seen', x), 409, /keine Warnung/);
    await post('/api/lager/expiry/seen', x);
    await post('/api/lager/expiry/seen', x);
    assert.deepStrictEqual(await short(), [['L1', 'bald', 60, true]]);
    assert.strictEqual((await list())[0].seen_by, 'Chef');
    await pass('L1', 15);
    assert.deepStrictEqual(await short(), [['L1', 'dringend', 60, false]]);
    assert.match((await notes())[0], /höchstens 7 Tagen.*10 Kartons = 60 Becher HU Charge L1/);
    await pass('L1', 6);
    assert.deepStrictEqual(await short(), [['L1', 'abgelaufen', 60, false]]);
    fails(await o('POST', '/api/lager/expiry/seen', { ...x, best_before: inDays(-1) }), 409, /bis sie ausgebucht/);
  });

  await t.test('Ausbuchen: nur mit Grund und Person, nie doppelt, nie mehr als frei', async () => {
    const url = '/api/lager/expiry/write-off';
    const x = { article_id: art, batch: 'L1', best_before: inDays(-1), location_id: a01, free_units: 10, qty_units: 4, reason: 'Entsorgt', staff_id: who };
    fails(await o('POST', url, { ...x, reason: ' ' }), 400, /was mit der Ware/);
    fails(await o('POST', url, { ...x, staff_id: null }), 400, /wer die Ware/);
    fails(await o('POST', url, { ...x, qty_units: 11 }), 409, /nur 10 Karton frei/);
    fails(await o('POST', url, { ...x, qty_units: 0 }), 400, /Menge/);
    assert.strictEqual((await fremd('POST', url, x)).status, 409);
    const both = await Promise.all([o('POST', url, x), o('POST', url, x)]);
    assert.deepStrictEqual(both.map(r => r.status).sort(), [200, 409]);
    assert.deepStrictEqual(await short(), [['L1', 'abgelaufen', 36, false]]);
    const tr = ok(await o('GET', '/api/lager/batches/L1'));
    assert.deepStrictEqual(tr.written_off.map(w => [w.units, w.reason, w.staff]), [[4, 'Entsorgt', 'Mira']]);
    assert.strictEqual(tr.on_hand[0].units, 6);
    await post(url, { ...x, free_units: 6, qty_units: 6 });
    assert.deepStrictEqual(await list(), []);
    assert.strictEqual((await db.q('SELECT 1 FROM expiry_alerts')).rows.length, 0);
  });

  await t.test('Reservierte Ware: vor Ablauf keine Warnung, nach Ablauf schon und nicht ausbuchbar', async () => {
    await stockUp(5, 'L2', 10);
    const or = (await post('/api/orders', { customerId: cu, lines: [{ article_id: art, qty: 5 }] }));
    const id = or.id || ok(await o('GET', '/api/state')).documents.find(d => d.type === 'Auftrag').id;
    await post(`/api/lager/orders/${id}/allocate`, { to_loc: v01 });
    assert.deepStrictEqual(await list(), []);
    await pass('L2', 11);
    assert.deepStrictEqual((await list()).map(x => [x.batch, x.stage, x.qty_base, x.free_base]), [['L2', 'abgelaufen', 30, 0]]);
    fails(await o('POST', '/api/lager/expiry/write-off', { article_id: art, batch: 'L2', best_before: inDays(-1), location_id: a01, free_units: 0, qty_units: 1, reason: 'Entsorgt', staff_id: who }), 409, /neu zuteilen/);
  });

  await t.test('Vorwarnzeit je Artikel und Ausschalten', async () => {
    await stockUp(2, 'L3', 50);
    assert.ok(!(await short()).some(x => x[0] === 'L3'));
    const url = `/api/lager/articles/${art}/warn-days`;
    fails(await o('POST', url, { days: 0 }), 400, /Vorwarnzeit/);
    fails(await o('POST', url, { days: 731 }), 400, /Vorwarnzeit/);
    fails(await fremd('POST', url, { days: 60 }), 404, /nicht gefunden/);
    await post(url, { days: 60 });
    assert.ok((await short()).some(x => x[0] === 'L3' && x[1] === 'bald'));
    await post(url, { days: '' });
    assert.ok(!(await short()).some(x => x[0] === 'L3'));
    await db.q(`INSERT INTO flow_settings(company_id, flow_id, enabled) SELECT company_id, 12, false FROM articles WHERE id=$1`, [art]);
    assert.deepStrictEqual(await list(), []);
  });

  await t.test('Zweiter Musterauftrag zeigt abgelaufene und bald ablaufende Ware', async () => {
    ok(await admin('POST', '/api/admin/musterlauf', { zweiter: true }));
    const { rows } = await db.q(`SELECT e.batch, e.stage FROM expiry_alerts e JOIN companies c ON c.id=e.company_id WHERE c.wh_style='muster' ORDER BY e.batch`);
    assert.deepStrictEqual(rows, [{ batch: 'HU-D01', stage: 'abgelaufen' }, { batch: 'HU-D02', stage: 'dringend' }, { batch: 'HU-D03', stage: 'bald' }]);
  });
});
