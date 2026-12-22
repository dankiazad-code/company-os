'use strict';
// Zusammenspiel der Bausteine: Handy-App, Rechnung, Nachbestellung, Schichtplan und Kundenportal in einer Firma.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

const URL_ = process.env.TEST_DATABASE_URL;
test('Bausteine zusammen', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0), B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });

  let ip = 0;
  const client = () => {
    const c = { cookie: '' }, addr = `10.0.1.${++ip}`;
    c.req = async (method, path, body, headers = {}) => {
      const r = await fetch(B + path, { method, redirect: 'manual', headers: { 'X-COS': '1', 'X-Forwarded-For': addr, 'Content-Type': 'application/json', cookie: c.cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
      const text = await r.text();
      return { status: r.status, text, body: (r.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : null };
    };
    c.ok = async (...a) => { const x = await c.req(...a); assert.strictEqual(x.status, 200, `${a[1]}: ${x.text}`); return x.body; };
    c.login = async (email, pw, next) => { await c.ok('POST', '/api/auth/login', { email, password: pw }); if (next) await c.ok('POST', '/api/me/password', { current: pw, next }); return c; };
    c.do = async (type, body, at = new Date()) => {
      c.home ||= await c.ok('GET', '/api/app/home');
      return c.ok('POST', '/api/app/do', { key: crypto.randomUUID(), type, body, at: at.toISOString(), company_id: c.home.company.id, user_id: c.home.user.id });
    };
    return c;
  };
  const admin = await client().login('admin@t.de', 'Admin123456');
  const co = await admin.ok('POST', '/api/admin/companies', { name: 'Großhandel', ownerName: 'Chef', ownerEmail: 'chef@a.de' });
  const own = await client().login('chef@a.de', co.tempPassword, 'InhaberPass1');
  const person = async (name, email) => client().login(email, (await own.ok('POST', '/api/users', { name, email, role: 'member' })).tempPassword, 'Mitarbeiter1');
  const mia = await person('Mia', 'mia@a.de'), tom = await person('Tom', 'tom@a.de');
  await db.q(`UPDATE companies SET street='Weg 1', zip='11111', city='Köln', tax_no='1/2/3' WHERE id=$1`, [co.companyId]);

  const art = (await own.ok('POST', '/api/lager/articles', { sku: 'OL-1', name: 'Oliven', per_unit: 12, base_unit: 'Gläser', track_batch: true, price: 38.4 })).id;
  const loc = (await own.ok('POST', '/api/lager/locations', { code: 'A-03' })).id;
  await own.ok('POST', '/api/lager/locations', { code: 'V-77', kind: 'versand' });
  const po = (await own.ok('POST', '/api/lager/purchase-orders', { article_id: art, supplier: 'Olivenhof', qty_units: 20 })).id;
  const west = (await own.ok('POST', '/api/customers', { name: 'Markt West', street: 'Weg 2', zip: '11111', city: 'Köln', email: 'west@markt.de' })).id;
  await own.ok('POST', `/api/lager/articles/${art}/reorder`, { reorder_at: 17, reorder_qty: 10, supplier: 'Olivenhof' });
  const state = () => own.ok('GET', '/api/state');
  let order;

  await t.test('Buchungen am Handy lösen Bestellvorschlag und Rechnung aus wie im Büro', async () => {
    await mia.do('receive', { po_id: po, location_id: loc, qty_units: 20, batch: 'CH-1', best_before: '2099-01-31' });
    assert.strictEqual((await state()).reorders.length, 0);
    order = (await mia.do('order', { customerId: west, lines: [{ article_id: art, qty: 4 }] })).id;
    assert.strictEqual((await state()).reorders.length, 1, 'Bestellvorschlag sofort nach dem Auftrag am Handy');

    await mia.do('allocate', { order_id: order });
    await db.q(`UPDATE picks SET created_at=now()-interval '3 days'`);
    const ago = h => new Date(Date.now() - h * 3600e3), v = await mia.ok('GET', '/api/app/orders/' + order);
    await mia.do('pick', { order_id: order, line_ids: v.pick.lines.map(l => l.id) }, ago(50));
    await mia.do('deliveryNote', { order_id: order }, ago(49.5));
    await mia.do('handover', { order_id: order, driver: 'Sami', carrier: '', tour: 'T1', packages: 4 }, ago(49));
    // Zwei Tage ohne Netz: Das Lieferdatum auf der Rechnung ist der Tag der Zustellung, nicht der Übertragung
    await mia.do('delivered', { order_id: order, received_by: 'Frau Test', lines: [] }, ago(48));
    const s = await state(), no = s.documents.find(d => d.id === order).no, re = s.documents.filter(d => d.type === 'Rechnung' && d.from_no === no);
    assert.strictEqual(re.length, 1);
    assert.ok(Math.abs(new Date(re[0].delivered_at) - ago(48)) < 60e3, 'Lieferdatum der Rechnung: ' + re[0].delivered_at);
    assert.ok(s.outbox.some(o => o.document_id === re[0].id));
  });

  await t.test('Schreibt ein anderes Programm die Rechnungen, fordert Company OS sie nicht an', async () => {
    await own.ok('PUT', '/api/flows/5', { enabled: false });
    const id = (await mia.do('order', { customerId: west, lines: [{ article_id: art, qty: 1 }] })).id;
    await mia.do('allocate', { order_id: id });
    const v = await mia.ok('GET', '/api/app/orders/' + id);
    await mia.do('pick', { order_id: id, line_ids: v.pick.lines.map(l => l.id) });
    await mia.do('deliveryNote', { order_id: id });
    await mia.do('handover', { order_id: id, driver: 'Sami', tour: 'T2', packages: 1 });
    await mia.do('delivered', { order_id: id, received_by: 'Frau Test', lines: [] });
    const s = await state();
    assert.strictEqual(s.documents.filter(d => d.type === 'Rechnung').length, 1);
    assert.deepStrictEqual(s.billable, []);
    await own.ok('PUT', '/api/flows/5', { enabled: true });
    assert.deepStrictEqual((await state()).billable, [id]);
  });

  await t.test('Portal-Kunde sieht seine Lieferung, aber weder Rechnung noch Betrag und nichts Internes', async () => {
    await own.ok('PUT', '/api/portal', { enabled: true });
    const P = (await own.ok('GET', '/api/portal')).path;
    const pw = (await own.ok('POST', '/api/portal/users', { customerId: west, name: 'Einkauf', email: 'west@markt.de' })).tempPassword;
    const w = client();
    await w.ok('POST', P + '/api/login', { email: 'west@markt.de', password: pw });
    await w.ok('POST', P + '/api/password', { current: pw, next: 'KundenPass1' });
    const all = JSON.stringify([await w.ok('GET', P + '/api/deliveries'), await w.ok('GET', `${P}/api/deliveries/${order}`)]);
    for (const secret of [/RE-\d/, /38[.,]4/, /gross|price|amount/, /A-03/, /Mia|Tom/, /Sami/]) assert.doesNotMatch(all, secret);
    // Das Portal-Cookie öffnet nichts in der Firma, auch nicht unter deren Cookie-Namen
    const own2 = own.cookie.split('=')[0], tok = w.cookie.split('=')[1];
    for (const cookie of [w.cookie, `${own2}=${tok}`]) for (const p of ['/api/state', '/api/lager', '/api/app/home', '/api/team', '/api/ki', '/api/chatbot', '/api/portal']) assert.strictEqual((await w.req('GET', p, undefined, { cookie })).status, 401, p);
    assert.strictEqual((await own.req('GET', `${P}/api/deliveries`)).status, 401, 'Die Anmeldung der Firma öffnet das Portal nicht');
  });

  await t.test('Mitarbeiter sehen keine fremde Krankmeldung, keine fremden Zeiten und keine Verwaltung', async () => {
    const today = require('../src/team-regeln').today();
    await tom.ok('POST', '/api/team/absences', { kind: 'krank', from: today, to: today });
    assert.match(JSON.stringify(await own.ok('GET', '/api/team')), /krank/, 'der Inhaber sieht sie');
    const tomId = (await tom.ok('GET', '/api/me')).user.id;
    for (const who of [mia, admin]) {
      if (who === admin) await admin.ok('POST', '/api/session/company', { companyId: co.companyId });
      const team = await who.ok('GET', '/api/team');
      assert.ok(!JSON.stringify(team).includes('"kind":"krank"'), 'keine Krankmeldung im Plan');
      for (const p of ['/api/state', '/api/app/home', '/api/app/snapshot', '/api/lager']) assert.doesNotMatch(JSON.stringify(await who.ok('GET', p)).replace(/"catalog":\{.*?\}\]\}/, ''), /krank/i, p);
    }
    assert.deepStrictEqual((await mia.ok('GET', '/api/state')).audit, []);
    assert.strictEqual((await mia.ok('GET', '/api/app/time?user=' + tomId)).workMs, 0);
    for (const p of ['/api/app/time/team', '/api/app/time/team.csv', '/api/portal', '/api/admin/companies', '/api/admin/backup', '/api/admin/demo-link']) assert.strictEqual((await mia.req('GET', p)).status, 403, p);
  });
});
