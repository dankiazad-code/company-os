'use strict';
// Kundenportal: Jeder Kunde sieht nur seine eigenen Lieferungen, und das Portal öffnet nie die Oberfläche der Firma.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Kundenportal', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0); const B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });

  let ip = 0;
  const client = () => {
    const c = { cookie: '', raw: '' }, addr = `10.0.0.${++ip}`; // eigene Absender, damit die Begrenzung je IP nicht dazwischenkommt
    c.req = async (method, path, body, headers = {}) => {
      const r = await fetch(B + path, { method, redirect: 'manual', headers: { 'X-COS': '1', 'X-Forwarded-For': addr, 'Content-Type': 'application/json', cookie: c.cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) { c.raw = sc; c.cookie = sc.split(';')[0]; }
      const text = await r.text();
      return { status: r.status, headers: r.headers, text, body: (r.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : null };
    };
    return c;
  };
  const admin = client();
  await admin.req('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });
  const company = async (name, email) => {
    const r = (await admin.req('POST', '/api/admin/companies', { name, ownerName: 'Chef', ownerEmail: email })).body;
    const c = client();
    await c.req('POST', '/api/auth/login', { email, password: r.tempPassword });
    await c.req('POST', '/api/me/password', { current: r.tempPassword, next: 'InhaberPass1' });
    c.ok = async (...a) => { const x = await c.req(...a); assert.strictEqual(x.status, 200, `${a[1]}: ${x.text}`); return x.body; };
    c.id = r.companyId;
    return c;
  };
  const own = await company('Großhandel', 'chef@a.de'), other = await company('Andere Firma', 'chef@b.de');

  // Lager und zwei Kunden mit je einem Auftrag
  const art = (await own.ok('POST', '/api/lager/articles', { sku: 'OL-1', name: 'Oliven', per_unit: 12, base_unit: 'Gläser', track_batch: true, price: 38.4 })).id;
  const loc = (await own.ok('POST', '/api/lager/locations', { code: 'A-03' })).id, gate = (await own.ok('POST', '/api/lager/locations', { code: 'V-77', kind: 'versand' })).id;
  const staff = (await own.ok('POST', '/api/lager/staff', { name: 'Mira Geheim' })).id;
  const po = (await own.ok('POST', '/api/lager/purchase-orders', { article_id: art, supplier: 'Olivenhof', qty_units: 20 })).id;
  await own.ok('POST', `/api/lager/purchase-orders/${po}/receive`, { location_id: loc, staff_id: staff, qty_units: 20, batch: 'CH-1', best_before: '2099-01-31' });
  const west = (await own.ok('POST', '/api/customers', { name: 'Markt West', street: 'Weg 1', zip: '11111', city: 'Köln' })).id;
  const ost = (await own.ok('POST', '/api/customers', { name: 'Markt Ost' })).id;
  const oWest = (await own.ok('POST', '/api/orders', { customerId: west, ref: 'W-100', lines: [{ article_id: art, qty: 4 }] })).id;
  const oOst = (await own.ok('POST', '/api/orders', { customerId: ost, ref: 'O-200', lines: [{ article_id: art, qty: 2 }] })).id;
  const P = (await own.ok('GET', '/api/portal')).path;

  const access = async (customerId, email) => (await own.ok('POST', '/api/portal/users', { customerId, name: 'Einkauf', email })).tempPassword;
  const pwWest = await access(west, 'west@markt.de'), pwOst = await access(ost, 'ost@markt.de');
  const w = client(), o = client();

  await t.test('ist ausgeschaltet, bis der Inhaber es einschaltet', async () => {
    assert.strictEqual((await own.ok('GET', '/api/portal')).enabled, false);
    assert.strictEqual((await w.req('GET', P)).status, 404);
    assert.strictEqual((await w.req('POST', P + '/api/login', { email: 'west@markt.de', password: pwWest })).status, 404);
    await own.ok('PUT', '/api/portal', { enabled: true });
    assert.strictEqual((await w.req('GET', P)).status, 200);
  });

  await t.test('nur der Inhaber verwaltet Zugänge, und nur die der eigenen Firma', async () => {
    const m = await own.ok('POST', '/api/users', { name: 'Mitarbeiter', email: 'm@a.de', role: 'member' });
    const member = client();
    await member.req('POST', '/api/auth/login', { email: 'm@a.de', password: m.tempPassword });
    await member.req('POST', '/api/me/password', { current: m.tempPassword, next: 'Mitarbeiter1' });
    for (const [me, p, b] of [['GET', '/api/portal'], ['PUT', '/api/portal', { enabled: false }], ['POST', '/api/portal/users', { customerId: west, name: 'x', email: 'x@x.de' }]]) assert.strictEqual((await member.req(me, p, b)).status, 403);
    assert.strictEqual((await other.req('POST', '/api/portal/users', { customerId: west, name: 'x', email: 'x@x.de' })).status, 404, 'fremder Kunde');
    const id = (await own.ok('GET', '/api/portal')).users[0].id;
    assert.strictEqual((await other.req('POST', `/api/portal/users/${id}/reset`)).status, 404);
    assert.strictEqual((await other.req('DELETE', `/api/portal/users/${id}`)).status, 404);
    assert.strictEqual((await other.ok('GET', '/api/portal')).users.length, 0);
    assert.strictEqual((await own.req('POST', '/api/portal/users', { customerId: ost, name: 'x', email: 'WEST@markt.de' })).status, 409, 'E-Mail gehört zu genau einem Kunden');
  });

  await t.test('Startpasswort muss ersetzt werden, bevor Daten sichtbar sind', async () => {
    for (const [c, email, pw] of [[w, 'west@markt.de', pwWest], [o, 'ost@markt.de', pwOst]]) {
      assert.strictEqual((await c.req('GET', P + '/api/deliveries')).status, 401);
      assert.strictEqual((await c.req('POST', P + '/api/login', { email, password: pw })).status, 200);
      assert.match(c.raw, new RegExp(`Path=${P}; HttpOnly; SameSite=Strict`));
      assert.strictEqual((await c.req('GET', P + '/api/deliveries')).status, 403);
      assert.strictEqual((await c.req('GET', `${P}/lieferschein/${oWest}`)).status, 302);
      assert.strictEqual((await c.req('POST', P + '/api/password', { current: pw, next: 'kurz' })).status, 400);
      assert.strictEqual((await c.req('POST', P + '/api/password', { current: pw, next: 'KundenPass1' })).status, 200);
    }
  });

  await t.test('jeder Kunde sieht nur seine eigenen Lieferungen', async () => {
    const lw = (await w.req('GET', P + '/api/deliveries')).body.deliveries, lo = (await o.req('GET', P + '/api/deliveries')).body.deliveries;
    assert.deepStrictEqual(lw.map(d => d.id), [oWest]); assert.deepStrictEqual(lo.map(d => d.id), [oOst]);
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries/${oWest}`)).body.status, 'bestellt');
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries/${oOst}`)).status, 404);
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries/${oOst}?customer_id=${ost}`)).status, 404);
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries?q=O-200`)).body.deliveries.length, 0, 'auch die Suche bleibt beim eigenen Kunden');
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries?q=w-100`)).body.deliveries.length, 1);
    assert.strictEqual((await w.req('GET', `${P}/api/deliveries/quatsch`)).status, 404);
  });

  await t.test('Portal-Sitzung und Firmen-Sitzung öffnen nie die jeweils andere Seite', async () => {
    const token = w.cookie.split('=')[1];
    for (const cookie of [w.cookie, `cos_sid=${token}`]) for (const p of ['/api/state', '/api/lager', '/api/me']) assert.strictEqual((await w.req('GET', p, undefined, { cookie })).status, 401, p);
    assert.strictEqual((await own.req('GET', P + '/api/deliveries')).status, 401);
    await other.ok('PUT', '/api/portal', { enabled: true });
    const P2 = (await other.ok('GET', '/api/portal')).path;
    assert.strictEqual((await w.req('GET', P2 + '/api/deliveries')).status, 401, 'Portal einer anderen Firma');
    assert.strictEqual((await w.req('POST', P + '/api/logout', {}, { 'X-COS': '' })).status, 403, 'ändernde Anfragen nur aus der eigenen Seite');
  });

  let dn;
  await t.test('Verlauf folgt dem Lager, ohne interne Angaben', async () => {
    const status = async () => (await w.req('GET', `${P}/api/deliveries/${oWest}`)).body;
    const pick = (await own.ok('POST', `/api/lager/orders/${oWest}/allocate`, { to_loc: gate })).pick;
    let d = await status();
    assert.strictEqual(d.status, 'vorbereitung'); assert.deepStrictEqual(d.items[0].lots, [], 'Charge steht erst fest, wenn die Ware unterwegs ist');
    await own.ok('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: staff, qty_units: 4 });
    assert.strictEqual((await status()).status, 'gepackt');
    dn = (await own.ok('POST', `/api/lager/picks/${pick.id}/delivery-note`, { staff_id: staff })).dn;
    d = await status();
    assert.strictEqual(d.delivery_note, null); assert.strictEqual((await w.req('GET', `${P}/lieferschein/${oWest}`)).status, 404, 'Lieferschein erst nach Übergabe');
    await own.ok('POST', `/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: staff, driver: 'Sami Fahrer', carrier: 'Spedition Nord', tour: 'T-GEHEIM', packages: 4 });
    d = await status();
    assert.strictEqual(d.status, 'unterwegs'); assert.strictEqual(d.delivery_note, dn.no); assert.strictEqual(d.items[0].lots[0].batch, 'CH-1');
    const line = (await own.ok('GET', '/api/lager')).pickLines[0].id;
    await own.ok('POST', `/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: 'Frau Wareneingang', lines: [{ pick_line_id: line, damaged: 1 }], note: 'INTERNE NOTIZ' });
    const r = await w.req('GET', `${P}/api/deliveries/${oWest}`);
    assert.strictEqual(r.body.status, 'zugestellt'); assert.strictEqual(r.body.deviation, 'offen'); assert.strictEqual(r.body.items[0].damaged, 1);
    assert.strictEqual(r.headers.get('cache-control'), 'no-store');
    const all = r.text + (await w.req('GET', P + '/api/deliveries')).text;
    for (const secret of ['Mira Geheim', 'Sami Fahrer', 'T-GEHEIM', 'INTERNE NOTIZ', 'V-77', 'A-03', '38.4', 'price', 'pick_id', 'Olivenhof']) assert.ok(!all.includes(secret), secret);
    assert.strictEqual((await w.req('GET', P + '/api/deliveries?open=1')).body.deliveries.length, 0);
  });

  await t.test('Lieferschein nur für den eigenen Kunden', async () => {
    const r = await w.req('GET', `${P}/lieferschein/${oWest}`);
    assert.strictEqual(r.status, 200); assert.ok(r.text.includes(dn.no)); assert.ok(r.text.includes(`href="${P}#${oWest}"`)); assert.ok(!r.text.includes('/#lager'));
    assert.strictEqual((await o.req('GET', `${P}/lieferschein/${oWest}`)).status, 404);
    assert.strictEqual((await client().req('GET', `${P}/lieferschein/${oWest}`)).status, 302);
    assert.ok((await own.req('GET', `/lager/ls/${dn.id}`)).text.includes('href="/#lager"'), 'die Firma kommt weiter in ihr Lager zurück');
  });

  await t.test('Sperre nach 5 falschen Versuchen verrät nicht, ob es den Zugang gibt', async () => {
    const x = client(), seen = new Set();
    for (let i = 0; i < 6; i++) for (const email of ['ost@markt.de', 'niemand@markt.de']) { const r = await x.req('POST', P + '/api/login', { email, password: 'falsch' }); seen.add(r.status + r.text); }
    assert.strictEqual(seen.size, 1);
    assert.strictEqual((await x.req('POST', P + '/api/login', { email: 'ost@markt.de', password: 'KundenPass1' })).status, 401, 'gesperrt trotz richtigem Passwort');
  });

  await t.test('Zurücksetzen, Ausschalten und Datenschutz beenden den Zugang', async () => {
    const users = (await own.ok('GET', '/api/portal')).users, idOst = users.find(u => u.customer_id === ost).id;
    const neu = (await own.ok('POST', `/api/portal/users/${idOst}/reset`)).tempPassword;
    assert.strictEqual((await o.req('GET', P + '/api/deliveries')).status, 401);
    assert.strictEqual((await o.req('POST', P + '/api/login', { email: 'ost@markt.de', password: neu })).status, 200, 'Zurücksetzen hebt die Sperre auf');
    await own.ok('PUT', '/api/portal', { enabled: false });
    assert.strictEqual((await w.req('GET', P + '/api/deliveries')).status, 404);
    await own.ok('PUT', '/api/portal', { enabled: true });
    assert.strictEqual((await w.req('GET', P + '/api/deliveries')).status, 401, 'alte Sitzungen leben nicht wieder auf');
    assert.strictEqual((await own.ok('GET', `/api/customers/${west}/export`)).kundenportal[0].email, 'west@markt.de');
    await own.ok('POST', `/api/customers/${west}/erase`);
    assert.strictEqual((await w.req('POST', P + '/api/login', { email: 'west@markt.de', password: 'KundenPass1' })).status, 401);
    assert.strictEqual((await own.req('POST', '/api/portal/users', { customerId: west, name: 'x', email: 'neu@markt.de' })).status, 409);
    assert.strictEqual((await db.q(`SELECT count(*)::int AS n FROM audit_log WHERE action LIKE '%markt.de%'`)).rows[0].n, 0, 'keine E-Mail der Kunden im Protokoll');
  });
});
