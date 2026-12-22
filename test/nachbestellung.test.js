'use strict';
// Automatische Nachbestellung gegen eine echte PostgreSQL-Datenbank, über die HTTP-Schnittstelle wie im Browser.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Nachbestellung: Vorschlag, Freigabe, keine doppelten Bestellungen', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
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
  const state = async () => ok(await o('GET', '/api/state'));
  const level = async () => (await state()).stock[0];
  const open = async () => (await state()).reorders;
  const pos = async () => ok(await o('GET', '/api/lager')).purchaseOrders;

  const a01 = (await post('/api/lager/locations', { code: 'A-01' })).id, v01 = (await post('/api/lager/locations', { code: 'V-01', kind: 'versand' })).id;
  const who = (await post('/api/lager/staff', { name: 'Mira' })).id;
  const art = (await post('/api/lager/articles', { sku: 'BU', name: 'Bulgur', price: 10, per_unit: 10, base_unit: 'Beutel' })).id;
  const cu = (await post('/api/customers', { name: 'Kunde' })).id;
  const stockUp = async (n, extra = {}) => {
    const po = await post('/api/lager/purchase-orders', { article_id: art, supplier: 'Mühle', qty_units: n });
    await post(`/api/lager/purchase-orders/${po.id}/receive`, { location_id: a01, staff_id: who, qty_units: n, ...extra });
  };
  const order = qty => post('/api/orders', { customerId: cu, lines: [{ article_id: art, qty }] });
  const rule = { reorder_at: 5, reorder_qty: 20, supplier: 'Mühle', supplier_email: 'einkauf@muehle.de' };
  await stockUp(10);
  await stockUp(50, { batch: 'ALT', best_before: '2020-01-01' }); // abgelaufen, zählt nicht

  await t.test('Ohne Regel passiert nichts, falsche Regeln werden abgelehnt', async () => {
    const x = await level();
    assert.deepStrictEqual([x.free, x.available, x.reorder_at], [10, 10, null]);
    assert.deepStrictEqual(await open(), []);
    const url = `/api/lager/articles/${art}/reorder`;
    fails(await o('POST', url, { ...rule, reorder_at: '' }), 400, /Nachbestellen ab/);
    fails(await o('POST', url, { ...rule, reorder_at: -1 }), 400, /Nachbestellen ab/);
    fails(await o('POST', url, { ...rule, reorder_qty: 0 }), 400, /Bestellmenge/);
    fails(await o('POST', url, { ...rule, supplier: ' ' }), 400, /Lieferanten/);
    fails(await o('POST', url, { ...rule, supplier_email: 'x' }), 400, /E-Mail/);
    fails(await fremd('POST', url, rule), 404, /nicht gefunden/);
    await post(url, rule);
    assert.deepStrictEqual(await open(), [], '10 verfügbar, Meldebestand 5');
  });

  let sale;
  await t.test('Ein Auftrag macht den Artikel knapp: genau ein Vorschlag, noch keine Bestellung', async () => {
    const before = (await pos()).length;
    await order(4);
    assert.deepStrictEqual(await open(), [], 'noch 6');
    sale = await order(1);
    const [r, ...rest] = await open();
    assert.deepStrictEqual([r.qty_units, r.supplier, rest.length], [20, 'Mühle', 0]);
    await runAllTimedRules(); await runAllTimedRules();
    assert.strictEqual((await open()).length, 1);
    assert.strictEqual((await pos()).length, before, 'ohne Freigabe entsteht keine Bestellung');
    assert.strictEqual((await state()).outbox.filter(m => /muehle/.test(m.to_addr)).length, 0, 'nichts geht an den Lieferanten');
  });

  await t.test('Zuteilen verändert die verfügbare Menge nicht doppelt', async () => {
    const av = (await level()).available;
    await post(`/api/lager/orders/${sale.id}/allocate`, { to_loc: v01 });
    assert.strictEqual((await level()).available, av);
  });

  await t.test('Großer Auftrag erhöht die Menge, Storno nimmt den Vorschlag zurück', async () => {
    const big = await order(45);
    assert.strictEqual((await open())[0].qty_units, 60, 'verfügbar −40: 3 × 20 bringen den Bestand über 5');
    ok(await o('POST', `/api/documents/${big.id}/action`, { action: 'cancel' }));
    assert.strictEqual((await open())[0].qty_units, 20);
    ok(await o('POST', `/api/documents/${sale.id}/action`, { action: 'cancel' }));
    assert.deepStrictEqual(await open(), [], 'wieder 6 verfügbar');
    await order(1);
    assert.strictEqual((await open()).length, 1);
  });

  await t.test('Freigabe legt genau eine Bestellung an, auch bei Doppelklick', async () => {
    const [r] = await open(), n = (await pos()).length;
    assert.strictEqual((await fremd('POST', `/api/lager/reorders/${r.id}/release`, {})).status, 404);
    const two = await Promise.all([1, 2].map(() => o('POST', `/api/lager/reorders/${r.id}/release`, {})));
    const [x, y] = two.map(ok);
    assert.strictEqual(x.po.id, y.po.id);
    assert.strictEqual((await pos()).length, n + 1);
    assert.deepStrictEqual(await open(), []);
    const l = await level();
    assert.deepStrictEqual([l.available, l.inbound], [5, 20]);
    await runAllTimedRules();
    assert.deepStrictEqual(await open(), [], 'erwartete Ware zählt mit');

    await post(`/api/lager/purchase-orders/${x.po.id}/cancel`);
    assert.strictEqual((await open()).length, 1, 'nach dem Stornieren ist die Ware wieder knapp');
    fails(await o('POST', `/api/lager/purchase-orders/${x.po.id}/receive`, { location_id: a01, staff_id: who, qty_units: 20 }), 409, /storniert/);
    const received = (await pos()).find(p => p.status === 'erhalten');
    fails(await o('POST', `/api/lager/purchase-orders/${received.id}/cancel`, {}), 409, /eingegangen/);
  });

  await t.test('Nicht nötig: eine Woche Ruhe, danach neuer Vorschlag', async () => {
    const [r] = await open();
    await post(`/api/lager/reorders/${r.id}/reject`);
    fails(await o('POST', `/api/lager/reorders/${r.id}/release`, {}), 409, /nichts bestellt/);
    await runAllTimedRules();
    assert.deepStrictEqual(await open(), []);
    await db.q(`UPDATE articles SET reorder_pause_until=now() - interval '1 minute' WHERE id=$1`, [art]);
    await runAllTimedRules();
    assert.strictEqual((await open()).length, 1);
  });

  await t.test('Weniger bestellt als vorgeschlagen: kein sofortiger zweiter Vorschlag', async () => {
    await order(3); // verfügbar 2
    const [r] = await open();
    ok(await o('POST', `/api/lager/reorders/${r.id}/release`, { qty_units: 2 }));
    assert.deepStrictEqual(await open(), []);
  });

  await t.test('Automatisierung und Regel lassen sich ausschalten', async () => {
    ok(await o('PUT', '/api/flows/11', { enabled: false }));
    await post(`/api/lager/articles/${art}/reorder`, rule); // hebt die Pause auf
    assert.deepStrictEqual(await open(), []);
    ok(await o('PUT', '/api/flows/11', { enabled: true }));
    await runAllTimedRules();
    assert.strictEqual((await open()).length, 1);
    await post(`/api/lager/articles/${art}/reorder`, { off: true });
    assert.deepStrictEqual(await open(), []);
  });

  await t.test('Gleichzeitige Aufträge ergeben einen Vorschlag', async () => {
    await post(`/api/lager/articles/${art}/reorder`, { ...rule, reorder_at: 4 });
    (await Promise.all([1, 1, 1, 1].map(q => o('POST', '/api/orders', { customerId: cu, lines: [{ article_id: art, qty: q }] })))).forEach(ok);
    assert.strictEqual((await open()).length, 1);
    assert.deepStrictEqual(ok(await fremd('GET', '/api/state')).reorders, []);
  });

  await t.test('Zweiter Musterauftrag zeigt einen Vorschlag für Bulgur', async () => {
    ok(await admin('POST', '/api/admin/musterlauf', { zweiter: true }));
    const { rows } = await db.q(`SELECT a.sku, r.qty_units FROM reorders r JOIN articles a ON a.id=r.article_id JOIN companies c ON c.id=r.company_id WHERE c.wh_style='muster' AND r.status='offen'`);
    assert.deepStrictEqual(rows, [{ sku: 'DEMO-BU-01', qty_units: 20 }]);
  });
});
