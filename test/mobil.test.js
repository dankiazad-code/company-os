'use strict';
// Handy-App gegen eine echte PostgreSQL-Datenbank (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const URL_ = process.env.TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_; // vor dem Laden von src/db.js
const { parseCode, normCode, summarize } = require('../src/mobil');
const push = require('../src/push');

test('Barcodes: GTIN-Schreibweisen, GS1 mit Charge und MHD, Unfug', () => {
  assert.strictEqual(normCode('4006381333931'), '04006381333931');
  assert.strictEqual(normCode('4006381333932'), '4006381333932', 'falsche Prüfziffer bleibt, wie sie ist');
  assert.deepStrictEqual(parseCode(']C1010400638133393117281200' + '10OL-D01'), { text: '04006381333931', gtin: '04006381333931', batch: 'OL-D01', best_before: '2028-12-31' });
  assert.strictEqual(parseCode('0104006381333931' + '10AB\x1d15270315').best_before, '2027-03-15');
  assert.strictEqual(parseCode('(01)04006381333931(10)X').batch, 'X');
  assert.strictEqual(parseCode('a-03').text, 'A-03');
  assert.strictEqual(parseCode(']C101').gtin, null);
  assert.strictEqual(parseCode('').text, '');
});

test('Arbeitszeit: Pausen, Hinweise, Tageswechsel', () => {
  const e = (a, b, k = 'ende') => ({ started_at: a, ended_at: b, end_kind: k, corrected: false });
  const [d] = summarize([e('2026-12-01T07:00:00Z', '2026-12-01T11:00:00Z', 'pause'), e('2026-12-01T11:10:00Z', '2026-12-01T15:00:00Z')]);
  assert.strictEqual(d.breakMs, 10 * 60e3);
  assert.deepStrictEqual(d.hints, ['Weniger als 30 Minuten Pause'], 'Unterbrechungen unter 15 Minuten zählen nicht als Pause');
  assert.deepStrictEqual(summarize([e('2026-12-01T07:00:00Z', '2026-12-01T11:00:00Z', 'pause'), e('2026-12-01T11:30:00Z', '2026-12-01T15:00:00Z')])[0].hints, []);
  assert.strictEqual(summarize([e('2026-12-01T22:59:00Z', '2026-12-01T23:30:00Z')])[0].day, '2026-12-01');
  assert.strictEqual(summarize([e('2026-12-01T23:01:00Z', '2026-12-01T23:30:00Z')])[0].day, '2026-12-02', 'Tag nach deutscher Zeit');
});

test('Push: nur bekannte Dienste, gleiche Meldungen werden zusammengefasst', () => {
  assert.ok(push.validEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(push.validEndpoint('https://web.push.apple.com/x'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.de/x', 'https://db:5432/', 'x']) assert.ok(!push.validEndpoint(bad), bad);
  const r = i => ({ id: i, company_id: 'a', tag: 'auftrag', title: 'Neuer Auftrag', body: 'AB-' + i, url: '/', user_ids: null, except_user_id: null });
  assert.deepStrictEqual(push.bundle([r(1), r(2)]).map(x => [x.title, x.body]), [['2 neue Aufträge', 'AB-1, AB-2']]);
});

test('Sprachbefehle werden richtig gedeutet', () => {
  const { parse } = require('../public/app/voice');
  for (const [text, cmd, arg = ''] of [['Pause beenden', 'in'], ['Pause', 'pause'], ['Feierabend!', 'out'], ['Suche grüne Oliven', 'search', 'grüne Oliven'], ['Öffne Auftrag 12', 'order', '12'],
    ['nächste', 'done'], ['zurück', 'back'], ['Nein', 'no'], ['Jacke', '']]) assert.deepStrictEqual(parse(text), { cmd, arg }, text);
});

test('Offline-Start: jede Datei der Seite liegt im Zwischenspeicher des Service Workers', () => {
  const fs = require('node:fs'), path = require('node:path'), dir = path.join(__dirname, '../public/app');
  const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8'), shell = [...sw.match(/SHELL = \[(.*?)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  for (const f of shell) assert.ok(f === '/app/' || fs.existsSync(path.join(dir, f.replace('/app/', ''))), f);
  for (const [, f] of fs.readFileSync(path.join(dir, 'index.html'), 'utf8').matchAll(/(?:script src|stylesheet" href)="([^"]+)"/g)) assert.ok(shell.includes(f), f);
  assert.ok(!shell.some(f => f.startsWith('/api/')), 'Firmendaten gehören nicht in diesen Speicher');
});

test('App: Scannen bis Zustellung, Nachreichen ohne Doppelbuchung, Zeiten, Fotos, Push', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0), B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });
  const client = () => {
    let cookie = '';
    const f = async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: r.status, headers: r.headers, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
    };
    f.login = async (email, pw, next) => {
      await f('POST', '/api/auth/login', { email, password: pw });
      if (next) await f('POST', '/api/me/password', { current: pw, next });
      f.home = (await f('GET', '/api/app/home')).body;
    };
    f.cmd = (type, body, { key = crypto.randomUUID(), at = new Date(), ...x } = {}) => ({ key, type, body, at: new Date(at).toISOString(), company_id: f.home.company.id, user_id: f.home.user.id, ...x });
    f.do = (type, body, o) => f('POST', '/api/app/do', f.cmd(type, body, o));
    return f;
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });
  const m = ok(await admin('POST', '/api/admin/musterlauf', { zweiter: true, guestName: 'Mira Kaya' }));
  await admin('POST', '/api/session/company', { companyId: m.companyId });
  await admin.login('admin@t.de', 'Admin123456');
  await admin('POST', '/api/session/company', { companyId: m.companyId });
  admin.home = ok(await admin('GET', '/api/app/home'));
  const mk = client();
  await mk.login(m.guestEmail, m.tempPassword, 'GastPasswort1');
  assert.strictEqual(mk.home.role, 'member');

  // Nur die App darf die Kamera benutzen
  assert.match((await mk('GET', '/app/')).headers.get('permissions-policy'), /camera=\(self\)/);
  assert.match((await mk('GET', '/')).headers.get('permissions-policy'), /camera=\(\)/);

  // Barcode hinterlegen und lesen
  const art = mk.home.articles.find(a => a.sku === 'DEMO-OL-01'), other = mk.home.articles.find(a => a.sku === 'DEMO-BU-01');
  const scan = async c => ok(await mk('GET', '/api/app/scan?code=' + encodeURIComponent(c)));
  assert.strictEqual((await scan('4006381333931')).type, 'unknown');
  ok(await mk.do('barcode', { article_id: art.id, code: '4006381333931' }));
  assert.strictEqual((await scan('0104006381333931' + '10OL-D01')).id, art.id);
  assert.strictEqual((await mk.do('barcode', { article_id: other.id, code: '04006381333931' })).status, 409, 'ein Barcode gehört zu genau einem Artikel');
  assert.strictEqual((await scan('a-03')).type, 'location');
  assert.strictEqual((await scan(m.orderNo)).type, 'order');
  assert.strictEqual((await scan('ol-d02')).type, 'article');

  // Wareneingang: dieselbe Buchung kommt nach einem Funkloch zweimal an
  const po = mk.home.receive.find(p => p.no === 'DEMO-BE-1001'), loc = mk.home.locations.find(l => l.code === 'A-03').id;
  const we = mk.cmd('receive', { po_id: po.id, location_id: loc, qty_units: 10, batch: 'OL-D01', best_before: '2028-12-31' });
  const w1 = ok(await mk('POST', '/api/app/do', we)), w2 = ok(await mk('POST', '/api/app/do', we));
  assert.deepStrictEqual(w2, w1);
  assert.strictEqual((await mk.do('receive', { ...we.body, qty_units: 9 })).status, 409, 'andere Zählung zur selben Bestellung wird gemeldet');
  // Der Benutzer Mira Kaya wird mit der gleichnamigen Person im Lager-Team verbunden, nicht doppelt angelegt
  assert.strictEqual((await db.q(`SELECT count(*)::int AS n FROM staff WHERE name='Mira Kaya' AND company_id=$1`, [m.companyId])).rows[0].n, 1);

  // Auftrag: zuteilen, dann alles Weitere ohne Internet erfasst und später nachgereicht
  const order = ok(await mk('GET', '/api/app/home')).orders.find(o => o.no === m.orderNo);
  assert.strictEqual(order.step, 'zuteilen');
  ok(await mk.do('allocate', { order_id: order.id }));
  const snap = ok(await mk('GET', '/api/app/snapshot'));
  const off = snap.orders.find(o => o.id === order.id);
  assert.ok(off.pick.lines.length && snap.barcodes.length && snap.lots.length);
  await db.q(`UPDATE picks SET created_at=now()-interval '5 hours'`);
  const h = n => new Date(Date.now() - n * 3600e3);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  assert.strictEqual((await mk.do('pick', { order_id: order.id, line_ids: ['falsch'] })).status, 409, 'geänderte Entnahme wird nicht still gebucht');
  const q = [
    mk.cmd('pick', { order_id: order.id, line_ids: off.pick.lines.map(l => l.id) }, { at: h(4) }),
    mk.cmd('deliveryNote', { order_id: order.id }, { at: h(3.9) }),
    mk.cmd('handover', { order_id: order.id, driver: 'Sami Aydin', carrier: '', tour: 'T1', packages: 4, signature: png }, { at: h(3) }),
    mk.cmd('delivered', { order_id: order.id, received_by: 'Frau Test', lines: [{ pick_line_id: off.pick.lines[0].id, damaged: 1, missing: 0 }], signature: png }, { at: h(2) }),
  ];
  for (const x of q) ok(await mk('POST', '/api/app/do', x));
  for (const x of q) ok(await mk('POST', '/api/app/do', x));
  const v = ok(await mk('GET', '/api/app/orders/' + order.id));
  assert.ok(Math.abs(new Date(v.dn.delivered_at) - h(2)) < 5000, 'Zustellzeit ist die Zeit am Handy, nicht die der Übertragung');
  assert.strictEqual(v.dn.deviation, 'offen');
  assert.strictEqual(v.dn.signatures.length, 2);
  assert.strictEqual((await db.q(`SELECT count(*)::int AS n FROM stock_moves WHERE ref IN ($1,$2)`, [v.pick.no, v.dn.no])).rows[0].n, v.pick.lines.length * 2);
  const ls = (await mk('GET', '/lager/ls/' + v.dn.id)).body;
  assert.match(ls, /data:image\/png;base64/); assert.match(ls, /Frau Test/);

  // Schlüssel, Person, Uhrzeit
  assert.strictEqual((await mk.do('note', { customer_id: v.customer.id, text: 'x' }, { user_id: admin.home.user.id })).status, 409);
  assert.strictEqual((await mk.do('clock', { action: 'in' }, { at: Date.now() + 3600e3 })).status, 400);
  assert.strictEqual((await mk.do('constructor', {})).status, 400);
  ok(await mk.do('note', { customer_id: v.customer.id, text: 'Rampe 2 nutzen' }));
  assert.match(ok(await mk('GET', '/api/app/customers/' + v.customer.id)).note, /Lieferhinweis[\s\S]*Mira Kaya: Rampe 2 nutzen/);

  // Zeiterfassung, nachgereicht
  ok(await mk.do('clock', { action: 'in' }, { at: h(1.5) }));
  assert.ok(ok(await mk.do('clock', { action: 'in' })).repeated);
  ok(await mk.do('clock', { action: 'pause' }, { at: h(1) }));
  assert.strictEqual((await mk.do('clock', { action: 'in' }, { at: h(1.2) })).status, 409, 'widersprüchliche Zeit wird nicht still zurechtgebogen');
  ok(await mk.do('clock', { action: 'in' }, { at: h(0.5) }));
  ok(await mk.do('clock', { action: 'out' }));
  assert.strictEqual((await mk.do('clock', { action: 'out' })).status, 409);
  const rows = (await db.q('SELECT * FROM time_entries ORDER BY started_at')).rows;
  assert.strictEqual(rows.length, 2);
  const edit = { started_at: h(1.6), ended_at: h(1), note: 'Kommen vergessen' };
  assert.strictEqual((await mk('PUT', '/api/app/time/entries/' + rows[0].id, { ...edit, note: '' })).status, 400, 'Korrektur braucht einen Grund');
  ok(await mk('PUT', '/api/app/time/entries/' + rows[0].id, edit));
  assert.strictEqual((await mk('POST', '/api/app/time/entries', { started_at: h(1.2), ended_at: h(1.1), note: 'x' })).status, 409, 'Überschneidung');
  assert.strictEqual((await mk('GET', '/api/app/time/team')).status, 403, 'Mitarbeiter sehen keine fremden Zeiten');
  assert.ok(ok(await admin('GET', '/api/app/time/team')).people.find(p => p.id === mk.home.user.id).workMs > 0);
  assert.match((await admin('GET', '/api/app/time/team.csv')).body, /Mira Kaya;/);
  assert.strictEqual(ok(await mk('GET', '/api/app/time?user=' + admin.home.user.id)).workMs, ok(await mk('GET', '/api/app/time')).workMs, 'Mitarbeiter bekommt immer nur eigene Zeiten');
  assert.ok((await db.q(`SELECT 1 FROM audit_log WHERE action LIKE 'Zeiteintrag geändert:%Kommen vergessen'`)).rows.length);

  // Schadensfoto
  const jpg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64');
  assert.strictEqual((await mk.do('photo', { kind: 'schaden', image: 'data:image/jpeg;base64,' + Buffer.alloc(200, 65).toString('base64') })).status, 400);
  const ph = ok(await mk.do('photo', { kind: 'schaden', image: jpg, order_id: order.id, note: '1 Karton nass' }));
  const img = await mk('GET', '/api/app/photos/' + ph.id);
  assert.strictEqual(img.headers.get('content-type'), 'image/jpeg');

  // Neuer Auftrag aus dem Büro: Push an die anderen, nicht an den, der ihn angelegt hat
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const sub = n => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/' + n, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  assert.strictEqual((await mk('POST', '/api/app/push', { ...sub('x'), endpoint: 'https://127.0.0.1/x' })).status, 400);
  ok(await mk('POST', '/api/app/push', sub('mira'))); ok(await admin('POST', '/api/app/push', sub('admin')));
  await db.q('DELETE FROM push_queue');
  const svc = other;
  ok(await admin('POST', '/api/orders', { customerId: v.customer.id, lines: [{ article_id: svc.id, qty: 1 }] }));
  const got = [];
  await push.flush(async (s, payload, o) => { require('web-push').generateRequestDetails(s, payload, o); got.push([s.endpoint.split('/').pop(), JSON.parse(payload)]); });
  assert.deepStrictEqual(got.map(x => x[0]), ['mira']);
  assert.strictEqual(got[0][1].title, 'Neuer Auftrag');
  assert.ok(!JSON.stringify(got).includes('Musterladen'), 'kein Kundenname auf dem Sperrbildschirm');
  await db.q(`INSERT INTO push_queue(company_id, title) VALUES ($1,'x')`, [m.companyId]);
  await push.flush(async () => { throw Object.assign(new Error('weg'), { statusCode: 410 }); });
  assert.strictEqual((await db.q('SELECT 1 FROM push_subscriptions')).rows.length, 0, 'abgemeldete Geräte werden entfernt');

  // Etiketten und Mandantentrennung
  assert.match((await mk('GET', '/etiketten')).body, /A-03[\s\S]*DEMO-OL-01/);
  const o2 = ok(await admin('POST', '/api/admin/companies', { name: 'Fremd', ownerName: 'X', ownerEmail: 'x@t.de' }));
  const x = client(); await x.login('x@t.de', o2.tempPassword, 'Fremdes1234');
  assert.strictEqual(ok(await x('GET', '/api/app/scan?code=4006381333931')).type, 'unknown');
  for (const p of ['orders/' + order.id, 'photos/' + ph.id, 'articles/' + art.id, 'locations/' + loc, 'customers/' + v.customer.id, 'time?user=' + mk.home.user.id]) {
    const r = await x('GET', '/api/app/' + p);
    assert.ok(r.status === 404 || (p.startsWith('time') && r.body.workMs === 0), p + ' ' + r.status);
  }
  assert.strictEqual((await x.do('delivered', { order_id: order.id, received_by: 'x' })).status, 404);
  assert.strictEqual((await x('PUT', '/api/app/time/entries/' + rows[0].id, edit)).status, 404);

  // Löschung nach DSGVO nimmt Fotos und Unterschriften mit
  ok(await admin('POST', `/api/customers/${v.customer.id}/erase`, {}));
  assert.strictEqual((await db.q('SELECT (SELECT count(*) FROM photos)::int + (SELECT count(*) FROM signatures)::int AS n')).rows[0].n, 0);
});
