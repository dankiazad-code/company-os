'use strict';
// Demo zum Anklicken: geheimer Link, eigene Musterfirma je Besucher, Drehbuch „40 Kartons“, Sperren und Aufräumen.
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Demo-Link: abgeschottete Musterfirma je Besucher', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth'), besuch = require('../src/besuch');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0); const B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });
  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: r.status, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
    };
  };
  const count = async (sql, p) => (await db.q(`SELECT count(*)::int AS n FROM ${sql}`, p)).rows[0].n;
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });
  const real = (await admin('POST', '/api/admin/companies', { name: 'Echte Firma', city: 'X', preset: 'handel', ownerName: 'I', ownerEmail: 'inhaber@t.de' })).body.companyId;
  const realUser = (await db.q(`SELECT id FROM users WHERE email='inhaber@t.de'`)).rows[0].id;

  // Ohne eingeschalteten Link gibt es keine Demo
  assert.strictEqual((await admin('GET', '/api/admin/demo-link')).body.link, null);
  assert.strictEqual((await client()('GET', '/demo/irgendwas')).status, 404);
  assert.strictEqual((await client()('POST', '/api/demo-visit', { key: 'irgendwas' })).status, 404);
  assert.strictEqual((await client()('POST', '/api/demo-visit', {})).status, 404);
  const { link } = (await admin('POST', '/api/admin/demo-link', { on: true })).body;
  const key = link.path.split('/')[2];
  assert.ok(key.length >= 32, 'nicht zu erraten');
  assert.strictEqual((await admin('POST', '/api/admin/demo-link', { on: true })).body.link.path, link.path, 'erneutes Einschalten behält den Link');

  // Nur Ansehen legt nichts an
  assert.strictEqual((await client()('GET', link.path)).status, 200);
  assert.strictEqual(await count('companies'), 1);

  const a = client(), b = client();
  assert.strictEqual((await a('POST', '/api/demo-visit', { key })).status, 200);
  assert.strictEqual((await b('POST', '/api/demo-visit', { key })).status, 200);
  const me = (await a('GET', '/api/me')).body;
  assert.ok(me.user.isGuest && !me.user.isAdmin);
  assert.strictEqual(me.companies.length, 1);
  let st = (await a('GET', '/api/state')).body;
  assert.strictEqual(st.role, 'member');
  assert.ok(st.company.is_demo);
  assert.strictEqual(st.outbox.filter(o => o.status === 'gesendet').length, 0, 'keine E-Mail verschickt');
  const visitors = (await admin('GET', '/api/admin/companies')).body.companies.filter(c => /Demo/.test(c.name));
  assert.strictEqual(visitors.length, 0, 'Besuche überfluten die Firmenliste nicht');

  await t.test('Vorgeschichte liegt in der Vergangenheit und ist stimmig', async () => {
    const L = (await a('GET', '/api/lager')).body;
    const aj = L.articles.find(x => x.sku === 'AJ-01');
    assert.deepStrictEqual(L.stockBatches.filter(x => x.article_id === aj.id).map(x => [x.batch, x.free_base / 12]).sort(), [['AJ-0412', 11], ['AJ-0977', 30]]);
    assert.ok(L.stockBatches.every(x => !x.expired));
    for (const dn of L.deliveryNotes) {
      assert.ok(new Date(dn.created_at) <= new Date(dn.handed_at) && new Date(dn.handed_at) < new Date(dn.delivered_at) && new Date(dn.delivered_at) < new Date());
    }
    assert.ok(st.documents.every(d => new Date(d.date) < new Date()));
    assert.ok(st.documents.filter(d => d.type === 'Rechnung').every(d => new Date(d.due) > new Date()), 'keine überfällige Rechnung');
  });

  await t.test('Drehbuch: 40 bestellt, 40 gepackt, 39 angenommen, Rückruf 45 an 3 Kunden', async () => {
    const imp = (await a('POST', '/api/orders/import', { csv: st.tour.csv, dryRun: false })).body;
    assert.strictEqual(imp.created, 1, JSON.stringify(imp));
    st = (await a('GET', '/api/state')).body;
    const o = st.documents.find(d => d.customer_ref === st.tour.ref);
    const lager = async () => (await a('GET', '/api/lager')).body;
    let L = await lager();
    const vt = L.locations.find(l => l.kind === 'versand').id, who = L.staff[0].id;
    assert.strictEqual((await a('POST', `/api/lager/orders/${o.id}/allocate`, { to_loc: vt })).status, 200);
    L = await lager();
    const pick = L.picks.find(p => p.order_id === o.id), lines = L.pickLines.filter(l => l.pick_id === pick.id);
    const aj = batch => lines.find(l => l.batch === batch);
    assert.strictEqual(aj('AJ-0412').qty_units, 11);
    assert.strictEqual(aj('AJ-0977').qty_units, 7);
    assert.ok((await a('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: who, qty_units: 39 })).status >= 400, 'falsche Zählung wird abgelehnt');
    assert.strictEqual((await a('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: who, qty_units: 40 })).status, 200);
    assert.strictEqual((await a('POST', `/api/lager/picks/${pick.id}/delivery-note`, { staff_id: who })).status, 200);
    const dn = (await lager()).deliveryNotes.find(d => d.pick_id === pick.id);
    assert.strictEqual((await a('POST', `/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: who, driver: 'Sami Aydin', carrier: 'Spedition Muster', tour: 'T-07', packages: 40 })).status, 200);
    assert.strictEqual((await a('POST', `/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: 'Frau Muster', lines: lines.map(l => ({ pick_line_id: l.id, damaged: l.batch === 'AJ-0412' ? 1 : 0, missing: 0 })) })).status, 200);
    assert.strictEqual((await a('POST', `/api/lager/delivery-notes/${dn.id}/clear`, { note: 'Bruch bestätigt' })).status, 200);
    const nach = (await a('GET', '/api/state')).body;
    assert.ok(!nach.documents.some(d => d.type === 'Rechnung' && d.from_no === o.no), 'in der Demo schreibt das vorhandene Programm die Rechnung');
    assert.deepStrictEqual(nach.billable, []);
    const rc = (await a('GET', `/api/lager/batches/${st.tour.batch}`)).body;
    assert.strictEqual(new Set(rc.shipped.map(x => x.customer_no)).size, 3);
    assert.strictEqual(rc.shipped.reduce((n, x) => n + x.units, 0), 45);
    assert.strictEqual(rc.on_hand.length, 0);
    assert.strictEqual((await a('GET', '/api/lager/delivery-notes.csv')).status, 200);
  });

  await t.test('Besucher sehen weder einander noch echte Firmen', async () => {
    const mine = st.documents[0].id;
    assert.strictEqual((await a('GET', `/doc/${mine}`)).status, 200);
    assert.strictEqual((await b('GET', `/doc/${mine}`)).status, 404);
    assert.ok((await b('GET', '/api/state')).body.documents.every(d => d.customer_ref !== '4711'));
    const cid = (await a('GET', '/api/me')).body.companyId;
    for (const id of [real, cid]) assert.strictEqual((await b('POST', '/api/session/company', { companyId: id })).status, 403);
    assert.strictEqual((await a('GET', '/api/admin/companies')).status, 403);
    assert.strictEqual((await a('GET', '/api/admin/demo-link')).status, 403);
    assert.strictEqual((await a('POST', '/api/admin/demo-link', { on: false })).status, 403);
  });

  await t.test('Alles außer der Lager- und Belegarbeit ist gesperrt', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const free = /^\/api\/(auth\/logout|demo-visit(\/restart)?|customers(\/:id)?|documents(\/:id\/(action|payment))?|orders(\/import)?|lager\/.+|public\/.+)$/;
    let n = 0;
    for (const layer of app._router.stack) for (const [m, on] of Object.entries(layer.route?.methods || {})) {
      const p = layer.route.path;
      if (!on || m === 'get' || typeof p !== 'string' || !p.startsWith('/api/') || free.test(p)) continue;
      const r = await a(m.toUpperCase(), p.replace(/:\w+/g, id), {});
      assert.strictEqual(r.status, 403, `${m} ${p}`); n++;
    }
    assert.ok(n >= 15, `nur ${n} Wege geprüft`);
    // Lesen: nur, was die Demo zeigt. Neue Bereiche sind für Gäste von selbst gesperrt
    const readable = /^\/api\/(me|state|lager(\/.+)?|customers\/:id\/export|documents\/:id\/dunning|export\/invoices\.csv|public\/.+)$/;
    let g = 0;
    for (const layer of app._router.stack) {
      const p = layer.route?.path;
      if (!layer.route?.methods.get || typeof p !== 'string' || !p.startsWith('/api/') || readable.test(p)) continue;
      assert.strictEqual((await a('GET', p.replace(/:\w+/g, id))).status, 403, p); g++;
    }
    assert.ok(g >= 15, `nur ${g} lesende Wege geprüft`);
    for (const p of ['/api/team', '/api/team/trainings', '/api/ki', '/api/chatbot', '/api/portal', '/api/users', '/api/app/snapshot']) assert.strictEqual((await a('GET', p)).status, 403, p);
    assert.strictEqual((await a('POST', '/api/users', { email: 'inhaber@t.de', name: 'x', role: 'member' })).body.error, 'Das ist in der Demo ausgeschaltet.');
    assert.strictEqual(await count('memberships WHERE user_id=$1', [realUser]), 1);
  });

  await t.test('Von vorn, beenden, ablaufen, ausschalten', async () => {
    const before = (await a('GET', '/api/me')).body.companyId;
    assert.strictEqual((await a('POST', '/api/demo-visit/restart')).status, 200);
    st = (await a('GET', '/api/state')).body;
    assert.notStrictEqual(st.company.id, before);
    assert.ok(!st.documents.some(d => d.customer_ref === '4711'));
    assert.strictEqual(await count('companies WHERE id=$1', [before]), 0);
    assert.strictEqual((await admin('POST', '/api/demo-visit/restart')).status, 409);

    assert.strictEqual((await b('POST', '/api/auth/logout')).status, 200);
    assert.strictEqual(await count('users WHERE is_demo_visitor'), 1, 'Beenden löscht Gast und Musterfirma');
    assert.strictEqual(await count('companies WHERE demo_expires_at IS NOT NULL'), 1);

    // Neustart über den Link ersetzt den alten Besuch
    assert.strictEqual((await a('POST', '/api/demo-visit', { key })).status, 200);
    assert.strictEqual(await count('users WHERE is_demo_visitor'), 1);

    // Nach 7 Tagen räumt der Hintergrundlauf auf
    await db.q(`UPDATE companies SET demo_expires_at = now() - interval '1 minute' WHERE demo_expires_at IS NOT NULL`);
    assert.strictEqual(await db.tx(c => besuch.cleanUp(c)), 1);
    assert.strictEqual(await count('users WHERE is_demo_visitor'), 0);
    assert.strictEqual((await a('GET', '/api/state')).status, 401);

    // Ausschalten beendet laufende Demos und lässt echte Daten in Ruhe
    assert.strictEqual((await b('POST', '/api/demo-visit', { key })).status, 200);
    assert.strictEqual((await admin('POST', '/api/admin/demo-link', { on: false })).body.link, null);
    assert.strictEqual((await b('GET', '/api/state')).status, 401);
    assert.strictEqual((await client()('GET', link.path)).status, 404);
    assert.strictEqual(await count('companies'), 1);
    assert.strictEqual(await count('companies WHERE id=$1', [real]), 1);
    assert.strictEqual(await count('users'), 2);
    const k2 = (await admin('POST', '/api/admin/demo-link', { on: true })).body.link.path;
    assert.notStrictEqual(k2, link.path, 'neuer Link nach dem Ausschalten');
    await db.q(`UPDATE demo_links SET expires_at = now() - interval '1 minute'`);
    assert.strictEqual((await client()('GET', k2)).status, 404, 'abgelaufener Link');
  });
});
