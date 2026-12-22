'use strict';
// Vermietete Regalplätze gegen eine echte PostgreSQL-Datenbank.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Vermietete Regalplätze', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  const A = require('../src/auth');
  const ops = require('../src/ops');
  const R = require('../src/regal');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  let srv;
  t.after(async () => { if (srv) srv.close(); await db.pool.end(); });
  await db.migrate();
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  srv = require('../src/server').app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = async (email, pw, next) => {
    let cookie = '';
    const f = async (method, p, body) => {
      const r = await fetch(B + p, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: r.status, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
    };
    await f('POST', '/api/auth/login', { email, password: pw });
    if (next) await f('POST', '/api/me/password', { current: pw, next });
    return f;
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const fails = (r, status, re) => { assert.strictEqual(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
  const admin = await client('admin@t.de', 'Admin123456');
  const mk = async n => { const r = ok(await admin('POST', '/api/admin/companies', { name: 'Firma ' + n, preset: 'lebensmittel', ownerName: 'Chef', ownerEmail: n + '@t.de' })); return [r.companyId, await client(n + '@t.de', r.tempPassword, 'NeuesPasswort1')]; };
  const [coId, o] = await mk('eins');
  const [, other] = await mk('zwei');
  const mem = ok(await o('POST', '/api/users', { name: 'Mit', email: 'mit@t.de', role: 'member' }));
  const m = await client('mit@t.de', mem.tempPassword, 'NeuesPasswort1');
  const cust = async (name, x = {}) => ok(await o('POST', '/api/customers', { name, street: 'Weg 1', city: 'Köln', ...x })).id;
  const anna = await cust('Anna GmbH', { email: 'a@kunde.de' }), bert = await cust('Bert KG');
  const today = R.today(), m0 = R.monthStart(today), mEnd = R.monthEnd(today), next = R.monthStart(today, 1);
  const regal = async () => ok(await o('GET', '/api/regal'));
  const at = async code => (await regal()).locations.find(l => l.code === code);
  const rental = async no => (await regal()).rentals.find(r => r.no === no);
  const rent = async (cid, list, x = {}) => { const L = (await regal()).locations; return o('POST', '/api/regal/rentals', { customer_id: cid, location_ids: list.map(c => L.find(l => l.code === c).id), price: 18, start_date: m0, ...x }); };
  const co = async () => (await db.q('SELECT * FROM companies WHERE id=$1', [coId])).rows[0];
  const ctx = async () => ({ company: await co(), user: null });
  let A1;

  await t.test('Plätze in Reihe anlegen, vorhandene bleiben', async () => {
    assert.match(ok(await o('POST', '/api/regal/locations', { prefix: 'a-', from: 1, to: 10, name: 'Halle A' })).message, /10 Plätze/);
    assert.match(ok(await o('POST', '/api/regal/locations', { prefix: 'A-', from: 9, to: 12 })).message, /2 Plätze angelegt\. 2 gab es schon/);
    fails(await o('POST', '/api/regal/locations', { prefix: 'A-', from: 5, to: 1 }), 400, /ganze Zahlen/);
    assert.strictEqual((await regal()).locations.length, 12);
  });

  await t.test('Vertrag belegt die Plätze, doppelt vermieten geht nicht', async () => {
    A1 = ok(await rent(anna, ['A-01', 'A-02', 'A-03'])).id;
    const l = await at('A-01');
    assert.deepStrictEqual([l.state, l.customer], ['vermietet', 'Anna GmbH']);
    fails(await rent(bert, ['A-04', 'A-03']), 409, /A-03 ist ab .* an Anna GmbH vermietet/);
    assert.strictEqual((await at('A-04')).state, 'frei', 'nichts halb angelegt');
    const L = (await regal()).locations.find(x => x.code === 'A-05').id;
    const race = await Promise.all([anna, bert, anna, bert].map(c => o('POST', '/api/regal/rentals', { customer_id: c, location_ids: [L], price: 10, start_date: next })));
    assert.deepStrictEqual(race.map(r => r.status).sort(), [200, 409, 409, 409]);
    assert.strictEqual((await at('A-05')).state, 'reserviert');
    // auch an der Anwendung vorbei lehnt die Datenbank ab
    await assert.rejects(db.q(`INSERT INTO rental_spaces(company_id, rental_id, location_id, price, start_date, bill_from) SELECT company_id, rental_id, location_id, 1, start_date, bill_from FROM rental_spaces LIMIT 1`), { code: '23P01' });
  });

  await t.test('Eingaben werden geprüft', async () => {
    fails(await rent(bert, []), 400, /mindestens einen Platz/);
    fails(await rent(bert, ['A-06'], { price: '' }), 400, /Miete je Platz/);
    fails(await rent(bert, ['A-06'], { price: -1 }), 400, /Miete je Platz/);
    fails(await rent(bert, ['A-06'], { start_date: '2026-02-30' }), 400, /Mietbeginn/);
    fails(await rent(bert, ['A-06'], { end_date: '2020-01-01' }), 400, /vor dem Mietbeginn/);
    fails(await rent(bert, ['A-06'], { notice_months: 99 }), 400, /Kündigungsfrist/);
  });

  await t.test('Eigene Ware und vermietete Plätze schließen sich aus', async () => {
    const art = ok(await o('POST', '/api/lager/articles', { sku: 'OL', name: 'Oliven', per_unit: 12 })).id;
    const staff = ok(await o('POST', '/api/lager/staff', { name: 'Mira' })).id;
    const po = ok(await o('POST', '/api/lager/purchase-orders', { article_id: art, supplier: 'L', qty_units: 2 })).id;
    const get = async code => o('POST', `/api/lager/purchase-orders/${po}/receive`, { location_id: (await at(code)).id, staff_id: staff, qty_units: 2 });
    fails(await get('A-01'), 409, /A-01 ist an Anna GmbH vermietet/);
    ok(await get('A-07'));
    assert.strictEqual((await at('A-07')).state, 'eigen');
    fails(await rent(bert, ['A-07']), 409, /eigene Ware/);
    ok(await rent(bert, ['A-07'], { start_date: next }));
  });

  await t.test('Miete wird vorgeschlagen und erst nach Freigabe berechnet', async () => {
    let s = ok(await o('GET', '/api/state'));
    assert.deepStrictEqual(s.rentDue.map(x => [x.id, x.net]), [[A1, 54]]);
    assert.strictEqual(s.documents.length, 0, 'ohne Freigabe entsteht keine Rechnung');
    const c1 = await ctx();
    assert.strictEqual(await db.tx(c => ops.runTimedRules(c, c1)), 1);
    assert.strictEqual(await db.tx(c => ops.runTimedRules(c, c1)), 0, 'Hinweis nur einmal im Monat');
    assert.strictEqual((await db.q(`SELECT 1 FROM documents WHERE company_id=$1`, [coId])).rows.length, 0);
    fails(await o('POST', `/api/regal/rentals/${A1}/bill`), 409, /es fehlt: Anschrift der Firma, Steuernummer/);
    await db.q(`UPDATE companies SET street='X 1', zip='50667', city='Köln', tax_no='1/2' WHERE id=$1`, [coId]);
    const twice = await Promise.all([1, 2, 3].map(() => o('POST', `/api/regal/rentals/${A1}/bill`)));
    assert.deepStrictEqual(twice.map(r => r.status).sort(), [200, 409, 409], 'Doppelklick ergibt eine Rechnung');
    s = ok(await o('GET', '/api/state'));
    assert.strictEqual(s.rentDue.length, 0);
    const d = s.documents[0];
    assert.deepStrictEqual([d.type, d.qty, d.price, d.amount, d.vat, d.gross, d.status], ['Rechnung', 3, 18, 54, 10.26, 64.26, 'offen']);
    assert.match(d.lines[0].service, /^Regalplatz-Miete .* 20\d\d: A-01, A-02, A-03$/);
    assert.strictEqual(s.outbox.filter(x => x.flow === 15).length, 1);
    const html = (await o('GET', `/doc/${d.id}`)).body;
    assert.match(html, /Leistungszeitraum/); assert.doesNotMatch(html, /Leistungsdatum/);
  });

  await t.test('Stornierte Mietrechnung macht den Monat wieder offen', async () => {
    const d = ok(await o('GET', '/api/state')).documents.find(x => x.type === 'Rechnung');
    ok(await o('POST', `/api/documents/${d.id}/action`, { action: 'cancel' }));
    const s = ok(await o('GET', '/api/state'));
    assert.strictEqual(s.rentDue[0].net, 54);
    assert.strictEqual(s.documents.find(x => x.type === 'Storno').period, d.period);
    ok(await o('POST', `/api/regal/rentals/${A1}/bill`));
  });

  await t.test('Kündigen: einzelne Plätze, nicht vor dem berechneten Zeitraum, Rücknahme', async () => {
    const r = (await regal()).rentals.find(x => x.id === A1), [a, b] = r.spaces;
    const stop = (ids, end_date) => o('POST', `/api/regal/rentals/${A1}/end`, { space_ids: ids, end_date });
    if (m0 !== mEnd) fails(await stop([a.id], m0), 409, /schon bis .* berechnet/);
    ok(await stop([a.id], mEnd));
    const L = (await at('A-01')).id;
    ok(await o('POST', '/api/regal/rentals', { customer_id: bert, location_ids: [L], price: 20, start_date: next }));
    assert.deepStrictEqual([(await at('A-01')).customer, (await at('A-01')).next.customer], ['Anna GmbH', 'Bert KG']);
    fails(await stop([a.id], ''), 409, /an Bert KG vermietet/);
    ok(await stop([b.id], R.monthEnd(today, 2))); ok(await stop([b.id], ''));
    assert.strictEqual((await rental(r.no)).spaces.find(s => s.id === b.id).end_date, null);
    fails(await stop([], mEnd), 400, /mindestens einen Platz/);
  });

  await t.test('Angebrochene und mehrere Monate, Übernahme laufender Verträge', async () => {
    const day = (s) => new Date(s + 'T10:00:00Z');
    const c0 = { ...(await ctx()), silent: true };
    const id8 = (await at('A-08')).id, id9 = (await at('A-09')).id;
    const id = await db.tx(async c => {
      const x = await R.createRental(c, c0, { customer_id: bert, location_ids: [id8], price: 18, start_date: '2024-01-17', end_date: '2024-03-10', vat_rate: 0 });
      await R.addSpaces(c, c0, x.id, { location_ids: [id9], price: 18, start_date: '2020-05-01', end_date: '2024-02-29', bill_from: '2024-02-01' });
      return x.id;
    });
    const j = await db.tx(c => R.bill(c, c0, id, day('2024-01-20')));
    // 15 von 31 Tagen: 18 × 15 / 31 = 8,71
    assert.deepStrictEqual([j.document.amount, j.document.vat, j.document.period], [8.71, 0, '17.01.2024 bis 31.01.2024']);
    assert.match(j.document.lines[0].service, /15 von 31 Tagen\): A-08, steuerfrei/);
    const f = await db.tx(c => R.bill(c, c0, id, day('2024-03-05')));
    // Februar: zwei Plätze, März: 10 von 31 Tagen = 5,81
    assert.deepStrictEqual(f.document.lines.map(l => [l.qty, l.price]), [[2, 18], [1, 5.81]]);
    await assert.rejects(db.tx(c => R.bill(c, c0, id, day('2024-06-01'))), /keine Miete offen/);
  });

  await t.test('Rechte und Mandantentrennung', async () => {
    assert.strictEqual((await m('GET', '/api/regal')).status, 200);
    for (const [p, b] of [['rentals', {}], ['locations', {}], [`rentals/${A1}/bill`], [`rentals/${A1}/end`, {}], [`rentals/${A1}/spaces`, {}]]) assert.strictEqual((await m('POST', '/api/regal/' + p, b)).status, 403, p);
    assert.strictEqual((await other('POST', `/api/regal/rentals/${A1}/bill`)).status, 404);
    assert.strictEqual((await other('POST', `/api/regal/rentals/${A1}/end`, { space_ids: [], end_date: mEnd })).status, 404);
    const x = ok(await other('GET', '/api/regal')); assert.deepStrictEqual([x.rentals, x.locations], [[], []]);
    const theirs = ok(await other('POST', '/api/customers', { name: 'Fremd' })).id;
    fails(await other('POST', '/api/regal/rentals', { customer_id: theirs, location_ids: [(await at('A-10')).id], price: 1, start_date: m0 }), 404, /Lagerplatz/);
    fails(await rent(theirs, ['A-10']), 404, /Kunde/);
  });

  await t.test('Datenschutz: laufender Vertrag sperrt das Löschen, Auskunft nennt die Plätze', async () => {
    fails(await o('POST', `/api/customers/${anna}/erase`), 409, /mietet noch Regalplätze/);
    const x = ok(await o('GET', `/api/customers/${anna}/export`));
    assert.ok(x.regalplaetze.some(y => y.platz === 'A-02'));
  });

  await t.test('Ausgeschaltete Automatik schlägt nichts vor', async () => {
    const c0 = await cust('Cem'); ok(await rent(c0, ['A-12']));
    assert.strictEqual(ok(await o('GET', '/api/state')).rentDue.length, 1);
    ok(await o('PUT', '/api/flows/15', { enabled: false }));
    assert.strictEqual(ok(await o('GET', '/api/state')).rentDue.length, 0);
  });

  await t.test('Beispielfirma Lebensmittel zeigt vermietete Plätze und lässt sich ersetzen', async () => {
    ok(await admin('POST', '/api/demo', { preset: 'lebensmittel' }));
    const x = ok(await admin('GET', '/api/regal'));
    assert.deepStrictEqual(['vermietet', 'reserviert', 'frei'].map(k => x.locations.filter(l => l.state === k).length), [8, 2, 6]);
    assert.strictEqual(ok(await admin('GET', '/api/state')).rentDue.length, 2);
    ok(await admin('POST', '/api/demo', { preset: 'lebensmittel' }));
  });
});
