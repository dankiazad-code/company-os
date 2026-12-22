'use strict';
// Sicherheit: Anmeldung, Zwei-Faktor, Rechte zwischen Firmen, Kopfzeilen.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const A = require('../src/auth');

test('Absender-Schlüssel fasst ein IPv6-Netz zusammen', () => {
  assert.strictEqual(A.ipKey('2001:db8:1:2:aaaa::1'), A.ipKey('2001:0db8:1:2:bbbb:cccc::9'));
  assert.notStrictEqual(A.ipKey('2001:db8:1:2::1'), A.ipKey('2001:db8:1:3::1'));
  assert.strictEqual(A.ipKey('::ffff:10.0.0.1'), '10.0.0.1');
});

const URL_ = process.env.TEST_DATABASE_URL;
test('Sicherheit über die Schnittstelle', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const PW = 'Richtig12345';
  const user = async (email, extra = {}) => (await db.q('INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw, active) VALUES ($1,$1,$2,$3,false,$4) RETURNING *',
    [email, A.hashPassword(PW), !!extra.admin, extra.active !== false])).rows[0];
  const firm = async (name, ...ms) => {
    const co = (await db.q('INSERT INTO companies(name) VALUES ($1) RETURNING *', [name])).rows[0];
    for (const [u, role] of ms) await db.q('INSERT INTO memberships VALUES ($1,$2,$3)', [u.id, co.id, role]);
    return co;
  };
  const admin = await user('admin@t.de', { admin: true }), eins = await user('eins@t.de'), zwei = await user('zwei@t.de'), mit = await user('mit@t.de');
  await user('aus@t.de', { active: false });
  const f1 = await firm('Eins', [eins, 'owner'], [mit, 'member']), f2 = await firm('Zwei', [zwei, 'owner']);

  const { app } = require('../src/server');
  const srv = app.listen(0), B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });
  let ipN = 0;
  const client = (ip = `10.1.0.${++ipN}`) => {
    let cookie = '';
    const f = async (method, path, body) => {
      const r = await fetch(B + path, { method, redirect: 'manual', headers: { 'X-COS': '1', 'Content-Type': 'application/json', 'X-Forwarded-For': ip, cookie }, body: body ? JSON.stringify(body) : undefined });
      if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
      return { status: r.status, headers: r.headers, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
    };
    f.login = (email, password = PW, totp) => f('POST', '/api/auth/login', { email, password, totp });
    return f;
  };
  const as = async email => { const c = client(); assert.strictEqual((await c.login(email)).status, 200); return c; };

  await t.test('Unbekannt, deaktiviert und falsch sehen gleich aus', async () => {
    const answers = [await client().login('niemand@t.de'), await client().login('aus@t.de'), await client().login('eins@t.de', 'falsch12345')];
    for (const a of answers) assert.deepStrictEqual([a.status, a.body], [401, answers[0].body]);
  });

  await t.test('Raten wird gebremst, auch gleichzeitig, ohne den Inhaber auszusperren', async () => {
    const bad = client();
    const st = (await Promise.all(Array.from({ length: 12 }, () => bad.login('zwei@t.de', 'falsch12345')))).map(r => r.status);
    assert.strictEqual(st.filter(s => s === 401).length, 5);
    assert.strictEqual((await bad.login('zwei@t.de')).status, 429, 'auch das richtige Passwort hilft diesem Absender jetzt nicht');
    await as('zwei@t.de');
    const no = client();
    for (let i = 0; i < 5; i++) await no.login('gibtsnicht@t.de', 'x');
    assert.strictEqual((await no.login('gibtsnicht@t.de', 'x')).status, 429, 'unbekannte Adressen genauso');
  });

  await t.test('Verteiltes Raten sperrt den Zugang', async () => {
    await db.q('UPDATE users SET failed_logins=49 WHERE id=$1', [mit.id]);
    await client().login('mit@t.de', 'falsch12345');
    assert.strictEqual((await client().login('mit@t.de')).status, 401);
    await db.q('UPDATE users SET locked_until=NULL WHERE id=$1', [mit.id]);
    await as('mit@t.de');
  });

  await t.test('Zwei-Faktor: Code gilt einmal, Raten ist begrenzt', async () => {
    const secret = A.totpSecret(), wrong = () => { const c = A.totp(secret); return c === '111111' ? '222222' : '111111'; };
    await db.q('UPDATE users SET totp_secret=$2, totp_enabled=true WHERE id=$1', [eins.id, secret]);
    assert.strictEqual((await client().login('eins@t.de')).body.needTotp, true);
    const code = A.totp(secret);
    const both = await Promise.all([client().login('eins@t.de', PW, code), client().login('eins@t.de', PW, code)]);
    assert.deepStrictEqual(both.map(r => r.status).sort(), [200, 401]);
    const st = [];
    for (let i = 0; i < 6; i++) st.push((await client().login('eins@t.de', PW, wrong())).status);
    assert.deepStrictEqual(st, [401, 401, 401, 401, 401, 429]);
    await db.q('UPDATE users SET totp_enabled=false WHERE id=$1', [eins.id]);
  });

  await t.test('Rechte: fremde Firma, fremde Zugänge, Administration', async () => {
    const o1 = await as('eins@t.de'), m = await as('mit@t.de');
    assert.strictEqual((await o1('POST', '/api/session/company', { companyId: f2.id })).status, 403);
    assert.strictEqual((await o1('POST', '/api/users', { name: 'Z', email: 'zwei@t.de' })).status, 409, 'Zugang einer fremden Firma');
    assert.strictEqual((await o1('POST', '/api/users', { name: 'A', email: 'admin@t.de' })).status, 409, 'Administrator');
    assert.strictEqual((await o1('POST', `/api/users/${zwei.id}/reset`)).status, 404);
    for (const c of [o1, m]) {
      assert.strictEqual((await c('GET', '/api/admin/companies')).status, 403);
      assert.strictEqual((await c('GET', '/api/admin/backup')).status, 403);
      assert.strictEqual((await c('POST', '/api/admin/musterlauf', {})).status, 403);
    }
    for (const [method, p, b] of [['POST', `/api/users/${eins.id}/reset`], ['PUT', `/api/users/${mit.id}`, { role: 'owner' }], ['DELETE', `/api/users/${eins.id}`], ['PUT', '/api/services', { services: [] }], ['PUT', '/api/flows/1', { enabled: false }]]) {
      assert.strictEqual((await m(method, p, b)).status, 403, `${method} ${p}`);
    }
    // Zwei Inhaber können sich nicht gleichzeitig gegenseitig entfernen
    await db.q(`UPDATE memberships SET role='owner' WHERE user_id=$1`, [mit.id]);
    const r = await Promise.all([o1('PUT', `/api/users/${mit.id}`, { role: 'member' }), m('PUT', `/api/users/${eins.id}`, { role: 'member' })]);
    assert.deepStrictEqual(r.map(x => x.status).sort(), [200, 400]);
  });

  await t.test('Öffnet der Administrator eine fremde Firma, steht es im Protokoll', async () => {
    const a = await as('admin@t.de');
    assert.strictEqual((await a('POST', '/api/session/company', { companyId: f1.id })).status, 200);
    assert.strictEqual((await db.q(`SELECT 1 FROM audit_log WHERE company_id=$1 AND user_id=$2 AND action='Administrator hat die Firma geöffnet'`, [f1.id, admin.id])).rows.length, 1);
    await db.q(`INSERT INTO backup_status(kind, ok, last_ok) VALUES ('lokal', true, now() - interval '2 days')`);
    assert.strictEqual((await a('GET', '/api/admin/backup')).body.backup.lokal.overdue, true);
  });

  await t.test('Kopfzeilen, kaputte Cookies, unbekannte Vorlage', async () => {
    const o = await as('zwei@t.de');
    const s = await o('GET', '/api/state');
    assert.strictEqual(s.headers.get('cache-control'), 'no-store');
    assert.ok(!JSON.stringify(s.body).includes('scrypt$'));
    assert.strictEqual((await fetch(B + '/api/me', { headers: { cookie: 'x=%E0%A4%A' } })).status, 401);
    assert.strictEqual((await o('POST', '/api/demo', { preset: 'constructor' })).status, 200);
  });

  await t.test('Website-Formular ist je Firma begrenzt', async () => {
    const st = [];
    for (let i = 0; i < 61; i++) st.push((await client(`10.9.${i}.1`)('POST', `/api/public/lead/${f2.public_key}`, { name: 'W', phone: '1', consent: true })).status);
    assert.deepStrictEqual([st.filter(x => x === 200).length, st[60]], [60, 429]);
  });
});
