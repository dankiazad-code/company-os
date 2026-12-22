'use strict';
// Gewinn-Auswertung: Rechenweg (Storno, Bruch, Preiswechsel, fehlender Preis) und wer sie sehen darf.
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Gewinn nach Kunden und Produkten, nur für den Inhaber', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth'), ops = require('../src/ops');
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
  const login = async (email, password) => { const c = client(); assert.strictEqual((await c('POST', '/api/auth/login', { email, password })).status, 200); return c; };
  const admin = await login('admin@t.de', 'Admin123456');
  const mk = async (name, email) => {
    const r = (await admin('POST', '/api/admin/companies', { name, preset: 'lebensmittel', ownerName: 'I', ownerEmail: email })).body;
    const c = await login(email, r.tempPassword);
    await c('POST', '/api/me/password', { current: r.tempPassword, next: 'InhaberPw12345' });
    return { id: r.companyId, c };
  };
  const { id: co, c: own } = await mk('Firma A', 'a@t.de');
  const other = await mk('Firma B', 'b@t.de');
  const ok = async p => { const r = await p; assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const rep = (z = 'alles') => ok(own('GET', `/api/gewinn?zeitraum=${z}`));
  const setPrice = (prices, valid_from) => own('PUT', '/api/gewinn/preise', { valid_from, prices });

  const oliven = (await ok(own('POST', '/api/lager/articles', { sku: 'OL-1', name: 'Oliven', price: 40, vat_rate: 7 }))).id;
  const ajvar = (await ok(own('POST', '/api/lager/articles', { sku: 'AJ-1', name: 'Ajvar', price: 30, vat_rate: 7 }))).id;
  const loc = (await ok(own('POST', '/api/lager/locations', { code: 'A1' }))).id, tor = (await ok(own('POST', '/api/lager/locations', { code: 'V1', kind: 'versand' }))).id;
  const staff = (await ok(own('POST', '/api/lager/staff', { name: 'Mira' }))).id;
  for (const article_id of [oliven, ajvar]) {
    const po = (await ok(own('POST', '/api/lager/purchase-orders', { article_id, supplier: 'L', qty_units: 100 }))).id;
    await ok(own('POST', `/api/lager/purchase-orders/${po}/receive`, { location_id: loc, staff_id: staff, qty_units: 100 }));
  }
  const markt = (await ok(own('POST', '/api/customers', { name: 'Markt' }))).id, laden = (await ok(own('POST', '/api/customers', { name: 'Laden' }))).id;
  // Auftrag bis zur Rechnung; damaged = Bruch in der ersten Zeile
  const deliver = async (customerId, lines, damaged = 0) => {
    const o = await ok(own('POST', '/api/orders', { customerId, lines }));
    if (lines.some(l => l.article_id)) {
      await ok(own('POST', `/api/lager/orders/${o.id}/allocate`, { to_loc: tor }));
      const lg = await ok(own('GET', '/api/lager')), pick = lg.picks.find(p => p.order_id === o.id);
      await ok(own('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: staff, qty_units: pick.qty_units }));
      await ok(own('POST', `/api/lager/picks/${pick.id}/delivery-note`, { staff_id: staff }));
      const dn = (await ok(own('GET', '/api/lager'))).deliveryNotes.find(d => d.order_id === o.id);
      await ok(own('POST', `/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: staff, driver: 'S', tour: '1', packages: dn.packages }));
      await ok(own('POST', `/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: 'X', lines: damaged ? [{ pick_line_id: lg.pickLines.find(l => l.pick_id === pick.id).id, damaged }] : [] }));
      if (damaged) await ok(own('POST', `/api/lager/delivery-notes/${dn.id}/clear`, { note: 'Bruch' }));
    }
    await ok(own('POST', `/api/documents/${o.id}/action`, { action: 'finish' }));
    return (await ok(own('GET', '/api/state'))).documents.find(d => d.type === 'Rechnung' && d.from_no === o.no);
  };
  const r1 = await deliver(markt, [{ article_id: oliven, qty: 10 }], 1); // 9 × 40 = 360, 1 Bruch
  const r2 = await deliver(laden, [{ article_id: ajvar, qty: 20 }]);     // 600

  await t.test('ohne Einkaufspreis steht dort kein Gewinn', async () => {
    const r = await rep();
    assert.deepStrictEqual([r.total.revenue, r.total.unknown, r.total.profit, r.total.margin, r.total.complete], [960, 960, null, null, false]);
    assert.ok(r.prices.find(p => p.article_id === oliven).cost === null && r.prices.find(p => p.article_id === oliven).sale === 40);
  });

  await t.test('Gewinn, Bruch als Verlust, Rangfolge nach Gewinn statt Umsatz', async () => {
    await ok(setPrice([{ article_id: oliven, price: '20,00' }], '2026-01-01'));
    let r = await rep();
    assert.deepStrictEqual([r.total.unknown, r.total.profit, r.total.complete], [600, 160, false], 'unbekannter Teil bleibt außen vor'); // 360 − 180 − 20
    assert.strictEqual(r.customers.at(-1).name, 'Laden'); assert.strictEqual(r.customers.at(-1).profit, null);
    await ok(setPrice([{ article_id: ajvar, price: 24.5 }], '2026-01-01'));
    r = await rep();
    assert.deepStrictEqual(r.customers.map(c => [c.name, c.revenue, c.cost, c.loss, c.profit]), [['Markt', 360, 180, 20, 160], ['Laden', 600, 490, 0, 110]]);
    assert.strictEqual(r.total.margin, 28.1); // 270 / 960
    assert.deepStrictEqual(r.items[0].parts.map(p => [p.name, p.profit]), [['Markt', 160]]);
    for (const k of ['customers', 'items']) assert.strictEqual(ops.r2(r[k].reduce((n, x) => n + x.profit, 0)), r.total.profit);
  });

  await t.test('neuer Einkaufspreis ändert alte Verkäufe nicht, vor dem ersten Preis gilt der erste', async () => {
    await db.q(`UPDATE documents SET date='2026-03-10T10:00Z', delivered_at='2026-03-10T10:00Z' WHERE id=$1`, [r2.id]);
    await ok(setPrice([{ article_id: ajvar, price: '28' }], '2026-06-01'));
    const laden = async () => (await rep()).customers.find(c => c.name === 'Laden').profit;
    assert.strictEqual(await laden(), 110);
    await db.q(`UPDATE documents SET delivered_at='2026-06-01T10:00Z' WHERE id=$1`, [r2.id]);
    assert.strictEqual(await laden(), 40);
    await db.q(`UPDATE documents SET delivered_at='2025-06-01T10:00Z' WHERE id=$1`, [r2.id]);
    assert.strictEqual(await laden(), 110);
  });

  await t.test('Storno hebt Umsatz und Kosten auf, auch nach einem Preiswechsel', async () => {
    await ok(own('POST', `/api/documents/${r2.id}/action`, { action: 'cancel' }));
    const l = (await rep()).customers.find(c => c.name === 'Laden');
    assert.deepStrictEqual([l.revenue, l.cost, l.profit, l.margin], [0, 0, 0, null]);
  });

  await t.test('Leistungen ohne Ware, auch mit Kosten 0', async () => {
    await deliver(laden, [{ service: 'Regalmiete', qty: 2, price: 50 }]);
    assert.ok((await rep()).prices.some(p => p.service === 'Regalmiete' && p.cost === null));
    await ok(setPrice([{ service: 'Regalmiete', price: 0 }], '2026-01-01'));
    const i = (await rep()).items.find(x => x.name === 'Regalmiete');
    assert.deepStrictEqual([i.profit, i.margin, i.complete], [100, 100, true]);
  });

  await t.test('Zeitraum nach deutscher Zeit', async () => {
    const y = (await db.q(`SELECT extract(year FROM now() AT TIME ZONE 'Europe/Berlin')::int AS y`)).rows[0].y;
    const markt = async z => (await rep(z)).customers.find(c => c.name === 'Markt')?.revenue ?? 0;
    await db.q('UPDATE documents SET date=$2 WHERE id=$1', [r1.id, `${y - 1}-12-31T23:30:00Z`]); // in Berlin schon Neujahr
    assert.deepStrictEqual([await markt('jahr'), await markt('vorjahr')], [360, 0]);
    await db.q('UPDATE documents SET date=$2 WHERE id=$1', [r1.id, `${y - 1}-12-31T22:30:00Z`]);
    assert.deepStrictEqual([await markt('jahr'), await markt('vorjahr')], [0, 360]);
    assert.strictEqual((await own('GET', '/api/gewinn?zeitraum=constructor')).status, 400);
  });

  await t.test('ungültige Eingaben ändern nichts', async () => {
    const n = async () => (await db.q('SELECT count(*)::int AS n FROM cost_prices')).rows[0].n, before = await n();
    for (const [p, d] of [[[{ article_id: ajvar, price: 5 }, { article_id: oliven, price: '-1' }], '2026-02-01'], [[{ article_id: ajvar, price: '' }], '2026-02-01'], [[{ article_id: ajvar, price: 5 }], '2026-02-31'], [[], '2026-02-01'], [[{ price: 5 }], '2026-02-01']]) {
      assert.ok([400, 404].includes((await setPrice(p, d)).status));
    }
    assert.strictEqual(await n(), before);
  });

  await t.test('nur der Inhaber: Mitarbeiter, Administrator, Demo-Gast und andere Firmen sehen nichts', async () => {
    const u = (await own('POST', '/api/users', { name: 'M', email: 'm@t.de', role: 'member' })).body;
    const mit = await login('m@t.de', u.tempPassword);
    await mit('POST', '/api/me/password', { current: u.tempPassword, next: 'MitarbeiterPw1' });
    await admin('POST', '/api/session/company', { companyId: co });
    const { link } = (await admin('POST', '/api/admin/demo-link', { on: true })).body;
    const gast = client(); await ok(gast('POST', '/api/demo-visit', { key: link.path.split('/')[2] }));
    const pid = (await db.q('SELECT id FROM cost_prices LIMIT 1')).rows[0].id;
    for (const [who, c] of [['Mitarbeiter', mit], ['Administrator', admin], ['Demo-Gast', gast]]) {
      for (const [m, p, b] of [['GET', '/api/gewinn'], ['GET', '/api/gewinn.csv?art=kunden'], ['PUT', '/api/gewinn/preise', { valid_from: '2026-01-01', prices: [{ article_id: ajvar, price: 1 }] }], ['DELETE', `/api/gewinn/preise/${pid}`]]) {
        assert.strictEqual((await c(m, p, b)).status, 403, `${who} ${m} ${p}`);
      }
    }
    assert.strictEqual((await client()('GET', '/api/gewinn')).status, 401);
    // auch als Inhaber eingetragen bekäme ein Demo-Gast nichts
    await db.q(`UPDATE memberships SET role='owner' WHERE user_id IN (SELECT id FROM users WHERE is_demo_visitor)`);
    assert.strictEqual((await gast('GET', '/api/gewinn')).status, 403);
    // die gemeinsamen Schnittstellen und das Protokoll verraten keinen Einkaufspreis
    for (const c of [mit, admin, own]) for (const p of ['/api/state', '/api/lager']) assert.ok(!/cost_price|24[.,]5["},]/.test(JSON.stringify((await c('GET', p)).body)), p);
    // andere Firma
    const b = await ok(other.c('GET', '/api/gewinn?zeitraum=alles'));
    assert.deepStrictEqual([b.customers.length, b.prices.some(p => p.article_id)], [0, false]);
    assert.strictEqual((await other.c('PUT', '/api/gewinn/preise', { valid_from: '2026-01-01', prices: [{ article_id: ajvar, price: 1 }] })).status, 404);
    assert.strictEqual((await other.c('DELETE', `/api/gewinn/preise/${pid}`)).status, 404);
  });

  await t.test('Tabelle und Beispielfirma', async () => {
    const csv = await ok(own('GET', '/api/gewinn.csv?art=kunden&zeitraum=alles'));
    assert.match(csv, /Rohgewinn/); assert.match(csv, /Markt/);
    await ok(own('POST', '/api/demo', { preset: 'lebensmittel' }));
    const r = await ok(own('GET', '/api/gewinn'));
    assert.ok(r.total.complete && r.total.profit > 0 && r.customers.length > 5);
    const rent = (await ok(own('GET', '/api/gewinn?zeitraum=alles'))).items.filter(x => /^Regalplatz-Miete/.test(x.name));
    assert.strictEqual(rent.length, 1, 'Miete aller Monate steht in einer Zeile');
    assert.ok(rent[0].complete && rent[0].profit === rent[0].revenue && rent[0].cost === 0);
    const m = await ok(admin('POST', '/api/admin/musterlauf', { zweiter: true }));
    await admin('POST', '/api/session/company', { companyId: m.companyId });
    assert.ok((await ok(admin('GET', '/api/gewinn'))).prices.every(p => p.cost > 0));
  });
});
