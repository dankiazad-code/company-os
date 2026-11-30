'use strict';
// Durchgängiger Test gegen eine echte PostgreSQL-Datenbank.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');

const URL_ = process.env.TEST_DATABASE_URL;
test('Ablauf vom Login bis zur bezahlten Rechnung', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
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
  assert.strictEqual((await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' })).status, 200);
  const mk = async (name, email) => (await admin('POST', '/api/admin/companies', { name, ownerName: 'Chef', ownerEmail: email })).body;
  const c1 = await mk('Firma Eins', 'eins@t.de');
  const c2 = await mk('Firma Zwei', 'zwei@t.de');

  const login = async (email, pw) => {
    const c = client();
    await c('POST', '/api/auth/login', { email, password: pw });
    assert.strictEqual((await c('GET', '/api/state')).status, 403, 'Startpasswort muss erst geändert werden');
    assert.strictEqual((await c('POST', '/api/me/password', { current: pw, next: 'NeuesPasswort1' })).status, 200);
    return c;
  };
  const o1 = await login('eins@t.de', c1.tempPassword);
  const o2 = await login('zwei@t.de', c2.tempPassword);

  await o1('PUT', '/api/services', { services: [{ name: 'Wartung', price: 100, unit: 'Termin' }] });
  const svc = (await o1('GET', '/api/state')).body.services[0];
  const cu = (await o1('POST', '/api/customers', { name: 'Kunde A', email: 'a@kunde.de', consent: true, serviceId: svc.id })).body;
  assert.strictEqual(cu.no, 'K-1001');
  assert.match(cu.draft, /^AN-\d{4}-001$/);

  // Mandantentrennung
  assert.strictEqual((await o2('PUT', `/api/customers/${cu.id}`, { name: 'x' })).status, 404);
  assert.strictEqual((await o2('GET', '/api/state')).body.customers.length, 0);

  const doc = () => o1('GET', '/api/state').then(r => r.body.documents);
  const by = async (type) => (await doc()).find(d => d.type === type);
  const act = async (id, action) => (await o1('POST', `/api/documents/${id}/action`, { action })).status;
  const an = await by('Angebot');
  assert.strictEqual(an.gross, 119);
  assert.strictEqual(await act(an.id, 'release'), 200);
  assert.strictEqual(await act(an.id, 'release'), 409, 'doppelte Freigabe wird abgewiesen');
  assert.strictEqual(await act(an.id, 'accept'), 200);
  const ab = await by('Auftrag');
  assert.strictEqual(await act(ab.id, 'finish'), 200);
  const re = await by('Rechnung');
  assert.strictEqual(re.status, 'offen');
  assert.strictEqual(await act(re.id, 'delete'), 400, 'Rechnung darf nicht gelöscht werden');
  assert.strictEqual(await act(re.id, 'pay'), 200);
  const st = (await o1('GET', '/api/state')).body;
  assert.strictEqual(st.customers[0].stage, 'Kunde');
  assert.ok(st.outbox.length >= 4, 'E-Mails im Postausgang');

  // Rollen: Mitarbeiter darf keine Zugänge anlegen
  const mem = (await o1('POST', '/api/users', { name: 'Mit', email: 'mit@t.de', role: 'member' })).body;
  const m = await login('mit@t.de', mem.tempPassword);
  assert.strictEqual((await m('POST', '/api/users', { name: 'X', email: 'x@t.de' })).status, 403);
  assert.strictEqual((await m('PUT', '/api/company', { name: 'X', vat_rate: 19 })).status, 403);
  assert.strictEqual((await m('GET', '/api/state')).body.customers.length, 1);

  // CSRF: ohne Header abgelehnt
  const raw = await fetch(B + '/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(raw.status, 403);

  // Website-Formular
  const key = st.company.public_key;
  const lead = await fetch(B + `/api/public/lead/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Web', email: 'w@kunde.de', consent: true }) });
  assert.strictEqual(lead.status, 200);

  // Beispielfirma
  assert.strictEqual((await o2('POST', '/api/demo', { preset: 'handwerk' })).status, 200);
  const demo = (await o2('GET', '/api/state')).body;
  assert.ok(demo.company.is_demo && demo.customers.length > 20);
  assert.ok(demo.outbox.every(x => x.status === 'ohne_versand'), 'Beispielfirma verschickt nie E-Mails');
});
