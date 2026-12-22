'use strict';
// Schichtplan, Tausch, Abwesenheiten und Schulungen über die HTTP-Schnittstelle gegen eine echte PostgreSQL-Datenbank.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/team-regeln');

test('Rechenregeln: Feiertage, Urlaubstage, Arbeitszeit', () => {
  assert.strictEqual(R.easter(2027), '2027-03-28');
  assert.strictEqual(R.holiday('2027-05-06'), 'Christi Himmelfahrt');
  assert.strictEqual(R.monday('2026-12-27'), '2026-12-21');
  // 21.12.2026 (Mo) bis 03.01.2027: 10 Werktage minus 25.12. (Fr) und 01.01. (Fr)
  assert.strictEqual(R.vacationDays('2026-12-21', '2027-01-03'), 8);
  assert.strictEqual(R.vacationDays('2026-12-21', '2027-01-03', [1, 2, 3, 4, 5], 2027), 0);
  assert.strictEqual(R.vacationDays('2026-12-21', '2026-12-27', [6]), 0, 'zweiter Weihnachtstag ist ein Samstag');
  const s = (id, day, start, end, break_min) => ({ id, user_id: 'u', day, start, end, break_min });
  assert.ok(R.overlaps(s(1, '2027-01-04', '22:00', '06:00', 0), s(2, '2027-01-05', '05:00', '09:00', 0)), 'Nachtschicht reicht in den Folgetag');
  const w = R.warnings([s(1, '2027-01-04', '14:00', '22:00', 30), s(2, '2027-01-05', '06:00', '14:00', 0), s(3, '2027-01-07', '06:00', '18:00', 60)]);
  assert.strictEqual(w[1], undefined);
  assert.deepStrictEqual(w[2], ['Über 6 Stunden: mindestens 30 Minuten Pause', 'Weniger als 11 Stunden Ruhezeit davor']);
  assert.deepStrictEqual(w[3], ['Mehr als 10 Stunden Arbeitszeit']);
});

const URL_ = process.env.TEST_DATABASE_URL;
test('Schichtplan, Abwesenheiten und Schulungen', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const media = process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-media-'));
  process.env.VIDEO_MAX_MB = '1';
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  const { app } = require('../src/server');
  const srv = app.listen(0); const B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); srv.closeAllConnections(); await db.pool.end(); fs.rmSync(media, { recursive: true, force: true }); });

  const pw = A.hashPassword('Test123456');
  const co = async name => (await db.q('INSERT INTO companies(name) VALUES ($1) RETURNING id', [name])).rows[0].id;
  const c1 = await co('Eins'), c2 = await co('Zwei');
  const person = async (name, company, role, admin = false) => {
    const id = (await db.q('INSERT INTO users(email,name,password_hash,must_change_pw,is_platform_admin) VALUES ($1,$2,$3,false,$4) RETURNING id', [`${name}@t.de`, name, pw, admin])).rows[0].id;
    if (role) await db.q('INSERT INTO memberships(user_id,company_id,role) VALUES ($1,$2,$3)', [id, company, role]);
    const r = await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'X-COS': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${name}@t.de`, password: 'Test123456' }) });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const call = async (method, p, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const x = await fetch(B + p, { method, headers: { 'X-COS': '1', cookie, ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: raw ? body : body && JSON.stringify(body) });
      return { status: x.status, headers: x.headers, body: (x.headers.get('content-type') || '').includes('json') ? await x.json() : Buffer.from(await x.arrayBuffer()) };
    };
    if (admin) await call('POST', '/api/session/company', { companyId: company });
    return { id, call, get: async (q = '') => (await call('GET', '/api/team' + q)).body,
      ok: async (m, p, b) => { const x = await call(m, '/api/team' + p, b); assert.strictEqual(x.status, 200, `${m} ${p}: ${JSON.stringify(x.body)}`); return x.body; },
      no: async (code, m, p, b) => { const x = await call(m, '/api/team' + p, b); assert.strictEqual(x.status, code, `${m} ${p}: ${JSON.stringify(x.body)}`); return x.body; } };
  };
  const [chef, mira, deniz, nora, admin, fremd] = [await person('chef', c1, 'owner'), await person('mira', c1, 'member'), await person('deniz', c1, 'member'),
    await person('nora', c1, 'member'), await person('admin', c1, null, true), await person('fremd', c2, 'owner')];
  // Woche in vier Wochen, weit genug weg von heute
  const mo = R.addDays(R.monday(R.today()), 28), day = n => R.addDays(mo, n);
  const shift = (user, n, start, end, extra = {}) => chef.ok('POST', '/shifts', { user_id: user?.id, day: day(n), start, end, break_min: 30, published: true, ...extra }).then(r => r.id);
  const plan = async p => (await p.get('?week=' + mo)).shifts;
  const holder = async id => (await plan(chef)).find(s => s.id === id)?.user_id;

  await t.test('Planen: Rechte, Entwürfe, Überschneidung, Mandantentrennung', async () => {
    await mira.no(403, 'POST', '/shifts', { day: day(0), start: '06:00', end: '14:00' });
    const id = await shift(mira, 0, '06:00', '14:00', { published: false });
    assert.strictEqual((await plan(mira)).length, 0, 'Entwürfe sieht das Team nicht');
    await chef.ok('POST', `/weeks/${mo}/publish`);
    assert.strictEqual((await plan(mira)).length, 1);
    await chef.no(409, 'POST', '/shifts', { user_id: mira.id, day: day(0), start: '13:00', end: '18:00' });
    await chef.no(400, 'POST', '/shifts', { user_id: mira.id, day: '2027-02-30', start: '13:00', end: '18:00' });
    await chef.no(400, 'POST', '/shifts', { day: day(0), start: '25:00', end: '18:00' });
    await chef.no(404, 'POST', '/shifts', { user_id: fremd.id, day: day(0), start: '06:00', end: '14:00' });
    await fremd.no(404, 'PUT', `/shifts/${id}`, { day: day(0), start: '06:00', end: '14:00' });
    await fremd.no(404, 'DELETE', `/shifts/${id}`);
    assert.strictEqual((await plan(fremd)).length, 0);
    const both = await Promise.all([1, 2].map(() => chef.call('POST', '/api/team/shifts', { user_id: nora.id, day: day(6), start: '08:00', end: '12:00' })));
    assert.deepStrictEqual(both.map(x => x.status).sort(), [200, 409], 'gleichzeitig nur einmal');
    const me = (await mira.get()).people;
    assert.ok(me.find(p => p.id === mira.id).balance && !me.find(p => p.id === deniz.id).balance, 'Kontingent nur für sich selbst');
  });

  await t.test('Tausch mit Gegenschicht: Zusage, Genehmigung, Plan', async () => {
    const a = await shift(mira, 1, '06:00', '14:00'), b = await shift(deniz, 1, '14:00', '22:00');
    await deniz.no(403, 'POST', `/shifts/${a}/swap`, {});
    await mira.ok('POST', `/shifts/${a}/swap`, { return_shift_id: b });
    await mira.no(409, 'POST', `/shifts/${a}/swap`, { to_user: nora.id });
    const w = (await deniz.get()).swaps[0];
    assert.strictEqual((await nora.get()).swaps.length, 0, 'gezielte Anfrage sieht nur die gefragte Person');
    await nora.no(404, 'POST', `/swaps/${w.id}/accept`);
    await mira.no(403, 'POST', `/swaps/${w.id}/accept`);
    await chef.no(409, 'POST', `/swaps/${w.id}/approve`);
    await deniz.ok('POST', `/swaps/${w.id}/accept`);
    await deniz.no(403, 'POST', `/swaps/${w.id}/approve`);
    assert.strictEqual(await holder(a), mira.id, 'ohne Genehmigung ändert sich nichts');
    const two = await Promise.all([1, 2].map(() => chef.call('POST', `/api/team/swaps/${w.id}/approve`)));
    assert.deepStrictEqual(two.map(x => x.status).sort(), [200, 409]);
    assert.strictEqual(await holder(a), deniz.id);
    assert.strictEqual(await holder(b), mira.id);
  });

  await t.test('Abgabe an alle, offene Schicht übernehmen, Planänderung beendet Anfragen', async () => {
    const a = await shift(mira, 2, '06:00', '14:00');
    await mira.ok('POST', `/shifts/${a}/swap`, { note: 'Arzttermin' });
    let w = (await nora.get()).swaps.find(x => x.shift_id === a);
    await nora.ok('POST', `/swaps/${w.id}/accept`);
    await chef.ok('PUT', `/shifts/${a}`, { user_id: mira.id, day: day(2), start: '07:00', end: '15:00', break_min: 30, published: true });
    await chef.no(409, 'POST', `/swaps/${w.id}/approve`);
    const open = await shift(null, 3, '06:00', '14:00');
    await nora.ok('POST', `/shifts/${open}/claim`);
    await deniz.no(409, 'POST', `/shifts/${open}/claim`);
    w = (await chef.get()).swaps.find(x => x.shift_id === open);
    await chef.ok('POST', `/swaps/${w.id}/approve`);
    assert.strictEqual(await holder(open), nora.id);
  });

  await t.test('Urlaub: Antrag, Kontingent, Genehmigung öffnet Schichten', async () => {
    await chef.ok('PUT', `/people/${mira.id}`, { vacation_days: '28,5', work_days: [1, 2, 3, 4, 5] });
    const s = await shift(mira, 4, '06:00', '14:00');
    const { id } = await mira.ok('POST', '/absences', { kind: 'urlaub', from: day(3), to: day(6), note: 'Familie' });
    await mira.no(409, 'POST', '/absences', { kind: 'urlaub', from: day(5), to: day(9) });
    await mira.no(403, 'POST', `/absences/${id}/approve`);
    await deniz.no(404, 'POST', `/absences/${id}/cancel`);
    await mira.no(403, 'POST', '/absences', { kind: 'urlaub', user_id: deniz.id, from: day(4), to: day(5) });
    assert.strictEqual((await deniz.get()).absences.length, 0, 'Urlaub anderer ist nicht sichtbar');
    assert.strictEqual((await chef.get()).absences.find(a => a.id === id).shifts, 1);
    await chef.ok('POST', `/absences/${id}/approve`);
    assert.strictEqual(await holder(s), null);
    await chef.no(409, 'PUT', `/shifts/${s}`, { user_id: mira.id, day: day(4), start: '06:00', end: '14:00', published: true });
    await mira.no(403, 'POST', `/absences/${id}/cancel`);
    const n = R.vacationDays(day(3), day(6), undefined, +R.today().slice(0, 4));
    assert.strictEqual((await mira.get()).people.find(p => p.id === mira.id).balance.left, 28.5 - n);
  });

  await t.test('Krankmeldung: nur Zeitraum, nur Person und Inhaber', async () => {
    const td = R.today();
    const { id } = await deniz.ok('POST', '/absences', { kind: 'krank', from: td, to: R.addDays(td, 2), note: 'Grippe' });
    const row = (await db.q('SELECT * FROM absences WHERE id=$1', [id])).rows[0];
    assert.strictEqual(row.note, '', 'ein mitgeschickter Grund wird verworfen');
    await assert.rejects(db.q(`UPDATE absences SET note='Grippe' WHERE id=$1`, [id]), /check/);
    assert.ok((await chef.get()).absences.some(a => a.id === id));
    for (const p of [mira, nora, admin]) assert.ok(!JSON.stringify(await p.get()).includes('krank'), 'Kollegen und Plattform-Administrator sehen nichts');
    await admin.no(404, 'POST', `/absences/${id}/seen`);
    await admin.no(403, 'POST', '/absences', { kind: 'krank', user_id: mira.id, from: td, to: td });
    await chef.ok('POST', `/absences/${id}/seen`);
    await deniz.ok('PUT', `/absences/${id}`, { to: R.addDays(td, 5) });
    assert.strictEqual((await chef.get()).absences.find(a => a.id === id).status, 'gemeldet', 'Verlängerung meldet sich erneut');
    const logs = JSON.stringify([(await db.q('SELECT action FROM audit_log')).rows, (await db.q('SELECT text FROM activity_log')).rows]);
    assert.ok(!/krank|grippe/i.test(logs), 'nichts davon im Protokoll');
    const team = require('../src/team');
    await db.q(`UPDATE absences SET from_date=current_date-900, to_date=current_date-800 WHERE id=$1`, [id]);
    await team.purgeSick(db.pool);
    assert.strictEqual((await db.q('SELECT 1 FROM absences WHERE id=$1', [id])).rows.length, 0);
  });

  await t.test('Woche kopieren', async () => {
    const next = day(7), n = (await plan(chef)).length;
    await chef.ok('POST', `/weeks/${next}/copy`);
    const got = (await chef.get('?week=' + next)).shifts;
    assert.strictEqual(got.length, n);
    assert.ok(got.every(s => !s.published));
    await chef.no(409, 'POST', `/weeks/${next}/copy`);
  });

  await t.test('Schulungen: Entwurf, Nachweis, neue Fassung, Video', async () => {
    const T = '/trainings';
    await mira.no(403, 'POST', T, { title: 'X' });
    const { id } = await chef.ok('POST', T, { title: 'Stapler', body: 'Schritt', published: false });
    await mira.no(404, 'POST', `${T}/${id}/done`, { revision: 1 });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(5000, 7)]);
    const up = (p, buf, type) => p.call('POST', `/api/team${T}/${id}/video`, buf, { 'Content-Type': type });
    assert.strictEqual((await up(mira, mp4, 'video/mp4')).status, 403);
    assert.strictEqual((await up(fremd, mp4, 'video/mp4')).status, 404);
    assert.strictEqual((await up(chef, Buffer.from('<html><script>böse</script></html>'), 'video/mp4')).status, 400);
    assert.strictEqual((await up(chef, mp4, 'text/html')).status, 400);
    assert.strictEqual((await up(chef, Buffer.alloc(1048577 + 5), 'video/mp4')).status, 413);
    assert.deepStrictEqual(fs.readdirSync(media), [], 'abgelehnte Dateien bleiben nicht liegen');
    assert.strictEqual((await up(chef, mp4, 'video/mp4')).status, 200);
    assert.strictEqual((await up(chef, mp4, 'video/mp4')).status, 200);
    assert.strictEqual(fs.readdirSync(media).length, 1, 'altes Video wird ersetzt');
    assert.strictEqual((await mira.call('GET', `/api/team${T}/${id}/video`)).status, 404, 'Entwurf');
    await chef.ok('PUT', `${T}/${id}`, { title: 'Stapler', body: 'Schritt', required: true, published: true });
    const part = await mira.call('GET', `/api/team${T}/${id}/video`, undefined, { Range: 'bytes=0-9' });
    assert.strictEqual(part.status, 206);
    assert.deepStrictEqual([part.body.length, part.headers.get('content-type')], [10, 'video/mp4']);
    assert.strictEqual((await fremd.call('GET', `/api/team${T}/${id}/video`)).status, 404);
    assert.strictEqual((await fetch(`${B}/api/team${T}/${id}/video`)).status, 401);
    await mira.ok('POST', `${T}/${id}/done`, { revision: 1 });
    const list = async p => (await p.call('GET', '/api/team' + T)).body;
    assert.ok((await list(mira)).trainings[0].done_at);
    assert.ok(!('done' in (await list(mira)).trainings[0]), 'Nachweise anderer nur für den Inhaber');
    assert.strictEqual((await list(chef)).trainings[0].done.length, 1);
    await chef.ok('PUT', `${T}/${id}`, { title: 'Stapler 2', body: 'Neu', required: true, published: true, again: true });
    assert.strictEqual((await list(mira)).trainings[0].done_at, null);
    await mira.no(409, 'POST', `${T}/${id}/done`, { revision: 1 });
    await chef.ok('DELETE', `${T}/${id}`);
    assert.deepStrictEqual(fs.readdirSync(media), []);
    await chef.ok('POST', T + '/templates');
    assert.strictEqual((await list(mira)).trainings.length, 0, 'Vorlagen sind Entwürfe');
  });

  await t.test('Zugang entfernt: kommende Schichten werden offen', async () => {
    const s = await shift(nora, 5, '06:00', '14:00');
    assert.strictEqual((await chef.call('DELETE', `/api/users/${nora.id}`)).status, 200);
    assert.strictEqual(await holder(s), null);
    assert.strictEqual((await nora.call('GET', '/api/team')).status, 401);
  });
});
