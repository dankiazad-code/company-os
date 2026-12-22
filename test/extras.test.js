'use strict';
// Ausbau der Handy-App: Wege im Lager, Team-Chat, Stempelstellen, Zählen per Foto (gegen einen nachgebauten KI-Dienst).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('node:crypto');
const R = require('../public/app/route');

const URL_ = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = URL_ || process.env.DATABASE_URL || 'postgres://localhost/x';

test('Weg: um Regale herum, nie hindurch', () => {
  // Eine Regalwand trennt zwei Gänge, nur rechts ist ein Durchgang
  const plan = { w: 5, h: 3, m: 1, start: [0, 0], blocks: [[0, 1], [2, 1], [3, 1]], places: { a: [1, 1] } };
  const r = R.route(plan, ['a']);
  assert.strictEqual(r.steps, 1); // von oben herantreten
  const p2 = { w: 5, h: 5, m: 1, start: [0, 0], blocks: [[0, 1], [1, 1], [2, 1], [3, 1]], places: { b: [0, 3] } };
  const q = R.route(p2, ['b']);
  assert.strictEqual(q.steps, 4 + 2 + 4);
  for (const leg of q.legs) for (const c of leg) assert.ok(!p2.blocks.some(b => b.join() === c.join()) && c.join() !== '0,3');
  // Rein und raus auf verschiedenen Seiten ginge durch das Regal hindurch: Der Weg muss zusammenhängen
  const all = q.legs.flat(); for (let i = 1; i < all.length; i++) assert.ok(Math.abs(all[i][0] - all[i - 1][0]) + Math.abs(all[i][1] - all[i - 1][1]) <= 1);
});

test('Weg: bei wenigen Halten nachweislich der kürzeste, bei vielen vollständig', () => {
  let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const perms = a => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])));
  let checked = 0;
  while (checked < 25) {
    const w = 7, h = 7, used = new Set(['0,0']), cell = () => { let c; do c = [rnd(w), rnd(h)]; while (used.has(c.join())); used.add(c.join()); return c; };
    const plan = { w, h, m: 1, start: [0, 0], blocks: Array.from({ length: 6 }, cell), places: Object.fromEntries(['a', 'b', 'c', 'd', 'z'].map(k => [k, cell()])) };
    if (R.unreachable(plan).length) continue;
    checked++;
    const r = R.route(plan, ['a', 'b', 'c', 'd'], { to: 'z' });
    // Unabhängige Gegenrechnung: jede Reihenfolge, jede Seite, eigene Breitensuche
    const no = new Set([...plan.blocks, ...Object.values(plan.places)].map(c => c.join()));
    const near = ([x, y]) => [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]].filter(([a, b]) => a >= 0 && b >= 0 && a < w && b < h && !no.has(a + ',' + b));
    const bfs = s => { const d = { [s.join()]: 0 }, q = [s]; for (const c of q) for (const n of near(c)) if (!(n.join() in d)) { d[n.join()] = d[c.join()] + 1; q.push(n); } return d; };
    const D = {}, dist = (a, b) => (D[a.join()] = D[a.join()] || bfs(a))[b.join()] ?? Infinity;
    const best = Math.min(...perms(['a', 'b', 'c', 'd']).map(o => { let layer = [[plan.start, 0]]; for (const k of [...o, 'z']) layer = near(plan.places[k]).map(c => [c, Math.min(...layer.map(([p, v]) => v + dist(p, c)))]); return Math.min(...layer.map(x => x[1])); }));
    assert.strictEqual(r.steps, best);
    assert.strictEqual(r.legs.reduce((n, l) => n + l.length - 1, 0), best);
  }
  // Nach jedem Halt neu gerechnet, bleibt der restliche Weg gleich lang: Man steht auf der Seite, auf der man angekommen ist
  const wp = R.suggest('ABC'.split('').flatMap(c => [1, 2, 3, 4, 5, 6].map(n => ({ id: c + n, code: `${c}-0${n}`, kind: 'lager' })))); wp.blocks = [[0, 4]];
  let rest = ['C5', 'A2', 'B5', 'A6', 'C1'], here = R.route(wp, rest), left = here.steps;
  while (rest.length > 1) { const id = here.order[0], leg = here.legs[0]; left -= leg.length - 1; rest = rest.filter(x => x !== id); here = R.route(wp, rest, { from: id, at: leg[leg.length - 1] }); assert.strictEqual(here.steps, left); }
  const locs = Array.from({ length: 24 }, (_, i) => ({ id: 'l' + i, code: `${'ABC'[i % 3]}-${String(i + 1).padStart(2, '0')}`, kind: 'lager' })), plan = R.clean(R.suggest(locs), locs.map(l => l.id));
  assert.deepStrictEqual(R.unreachable(plan), []);
  const r = R.route(plan, locs.map(l => l.id));
  assert.strictEqual(new Set(r.order).size, 24); assert.strictEqual(r.exact, false);
  // Übereinander liegende Plätze sind ein Halt, Unbekanntes wird gemeldet
  plan.places.l1 = plan.places.l0;
  const s = R.route(plan, ['l0', 'l1', 'fehlt']);
  assert.strictEqual(s.stops.length, 1); assert.deepStrictEqual(s.missing, ['fehlt']);
});

test('Chat, Lagerplan, Stempelstelle, Foto-Zählung', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  delete process.env.ANTHROPIC_API_KEY; delete process.env.AI_MODEL; process.env.AI_MONTHLY_LIMIT_USD = '10';
  const db = require('../src/db'), A = require('../src/auth'), push = require('../src/push');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const { app } = require('../src/server');
  const calls = []; let answer = {};
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }).on('end', () => { calls.push(JSON.parse(b)); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: calls[calls.length - 1].model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 2500, output_tokens: 800 } })); }); }).listen(0);
  const srv = app.listen(0);
  t.after(async () => { srv.closeAllConnections(); fake.closeAllConnections(); srv.close(); fake.close(); await db.pool.end(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ins = async (table, o) => (await db.q(`INSERT INTO ${table}(${Object.keys(o)}) VALUES (${Object.keys(o).map((_, i) => '$' + (i + 1))}) RETURNING *`, Object.values(o))).rows[0];
  const PW = 'Test1234567', co = await ins('companies', { name: 'Demo', is_demo: true }), other = await ins('companies', { name: 'Fremd' });
  const login = async (email, company, role) => {
    const u = await ins('users', { email, name: email.split('@')[0], password_hash: A.hashPassword(PW), must_change_pw: false }); await ins('memberships', { user_id: u.id, company_id: company.id, role });
    let cookie = '';
    const f = async (method, path, body) => { const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) }); const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0]; return { status: r.status, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() }; };
    await f('POST', '/api/auth/login', { email, password: PW });
    f.cmd = (type, body, at = new Date()) => ({ key: crypto.randomUUID(), type, body, at: new Date(at).toISOString(), company_id: company.id, user_id: u.id });
    f.do = (type, body, at) => f('POST', '/api/app/do', f.cmd(type, body, at));
    f.home = async () => (await f('GET', '/api/app/home')).body; f.id = u.id;
    return f;
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const chef = await login('chef@t.de', co, 'owner'), mia = await login('mia@t.de', co, 'member'), fremd = await login('fremd@t.de', other, 'owner');

  // ---- Chat
  const msg = mia.cmd('chat', { text: 'Rampe 2 ist frei' });
  ok(await mia('POST', '/api/app/do', msg)); ok(await mia('POST', '/api/app/do', msg));
  assert.strictEqual((await mia.do('chat', { text: '  ' })).status, 400);
  assert.strictEqual((await chef.home()).chat.unread, 1); assert.strictEqual((await mia.home()).chat.unread, 0); assert.strictEqual((await fremd.home()).chat.unread, 0);
  const got = ok(await chef('GET', '/api/app/chat')).messages;
  assert.deepStrictEqual(got.map(m => [m.text, m.by, m.mine]), [['Rampe 2 ist frei', 'mia', false]], 'nur einmal, trotz doppelter Übertragung');
  assert.deepStrictEqual(ok(await fremd('GET', '/api/app/chat')).messages, []);
  ok(await chef('POST', '/api/app/chat/read', { id: 1e9 })); // nie weiter als bis zur letzten vorhandenen
  await mia.do('chat', { text: 'Zweite' }, Date.now() - 3600e3);
  assert.strictEqual((await chef.home()).chat.unread, 1);
  assert.strictEqual((await fremd('DELETE', '/api/app/chat/' + got[0].id)).status, 403);
  await chef.do('chat', { text: 'Von mir' });
  const own = ok(await chef('GET', '/api/app/chat')).messages.pop();
  assert.strictEqual((await mia('DELETE', '/api/app/chat/' + own.id)).status, 403);
  ok(await chef('DELETE', '/api/app/chat/' + got[0].id));
  assert.strictEqual((await db.q('SELECT text FROM chat_messages WHERE id=$1', [got[0].id])).rows[0].text, '');
  const q = (await db.q(`SELECT title, body FROM push_queue WHERE tag='chat'`)).rows;
  assert.ok(q.every(x => !/Rampe|Zweite|mia/.test(x.title + x.body)), 'kein Inhalt auf dem Sperrbildschirm');
  assert.strictEqual(push.bundle([1, 2].map(id => ({ id, company_id: 'a', tag: 'chat', title: 'x', body: 'Zum Lesen öffnen', url: '/app/#chat', user_ids: null, except_user_id: null })))[0].body, 'Zum Lesen öffnen');
  await db.q(`UPDATE chat_messages SET created_at=now()-interval '91 days' WHERE id=$1`, [own.id]);
  await require('../src/mobil').cleanup(db);
  assert.strictEqual((await db.q('SELECT 1 FROM chat_messages WHERE id=$1', [own.id])).rowCount, 0);
  for (let i = 0; i < 55; i++) await ins('chat_messages', { company_id: co.id, user_id: mia.id, text: 'n' + i, written_at: new Date() });
  const p1 = ok(await chef('GET', '/api/app/chat')), p2 = ok(await chef('GET', '/api/app/chat?before=' + p1.messages[0].id));
  assert.strictEqual(p1.messages.length, 50); assert.ok(p1.more && !p2.more && p2.messages.length >= 5);

  // ---- Lagerplan
  const loc = await ins('locations', { company_id: co.id, code: 'A-01', name: '', kind: 'lager' }), foreign = await ins('locations', { company_id: other.id, code: 'X', name: '', kind: 'lager' });
  const plan = { w: 4, h: 4, m: 1.5, start: [0, 0], blocks: [[1, 1], [1, 1], [9, 9]], places: { [loc.id]: [2, 2], [foreign.id]: [3, 3] } };
  assert.strictEqual((await mia('PUT', '/api/app/plan', { plan })).status, 403);
  ok(await chef('PUT', '/api/app/plan', { plan }));
  assert.deepStrictEqual((await mia.home()).plan, { w: 4, h: 4, m: 1.5, start: [0, 0], blocks: [[1, 1]], places: { [loc.id]: [2, 2] } });
  assert.strictEqual((await fremd.home()).plan, null);
  const wall = await chef('PUT', '/api/app/plan', { plan: { ...plan, blocks: [[1, 2], [3, 2], [2, 1], [2, 3]] } });
  assert.strictEqual(wall.status, 400); assert.match(wall.body.error, /A-01 führt vom Eingang kein freier Weg/);
  for (const bad of [{}, { ...plan, w: 99 }, { ...plan, start: [2, 2] }, { ...plan, m: 'x' }, { ...plan, places: {} }]) assert.strictEqual((await chef('PUT', '/api/app/plan', { plan: bad })).status, 400);

  // ---- Stempelstelle
  assert.strictEqual((await mia('POST', '/api/app/clock-points', { name: 'Eingang' })).status, 403);
  assert.strictEqual((await mia('GET', '/api/app/clock-points')).status, 403, 'Adressen sieht nur der Inhaber');
  ok(await chef('POST', '/api/app/clock-points', { name: 'Eingang' }));
  let pt = ok(await chef('GET', '/api/app/clock-points')).points[0];
  assert.ok(pt.token.length >= 22);
  assert.strictEqual(ok(await mia('GET', '/api/app/clock-points/by-token/' + pt.token)).name, 'Eingang');
  assert.strictEqual((await fremd('GET', '/api/app/clock-points/by-token/' + pt.token)).status, 404);
  assert.strictEqual((await fremd.do('clock', { action: 'in', point: pt.token })).status, 404);
  assert.strictEqual((await mia('GET', '/stempelstelle/' + pt.id)).status, 403);
  assert.strictEqual((await fremd('GET', '/stempelstelle/' + pt.id)).status, 404);
  assert.match((await chef('GET', '/stempelstelle/' + pt.id)).body, /<svg[\s\S]*NFC-Chip hier aufkleben/);
  ok(await mia.do('clock', { action: 'in', point: pt.token }, Date.now() - 60e3));
  ok(await chef('POST', `/api/app/clock-points/${pt.id}/renew`, {}));
  assert.strictEqual((await mia.do('clock', { action: 'out', point: pt.token })).status, 404, 'alter Chip gilt nicht mehr');
  ok(await mia.do('clock', { action: 'out' }));
  ok(await chef('DELETE', '/api/app/clock-points/' + pt.id));
  const e = ok(await mia('GET', '/api/app/time')).days[0].entries[0];
  assert.deepStrictEqual([e.start_via, e.end_via], ['Eingang', ''], 'Name bleibt, auch wenn die Stelle gelöscht ist');

  // ---- Zählen per Foto
  const art = await ins('articles', { company_id: co.id, sku: 'OL-1', name: 'Oliven', unit: 'Karton', per_unit: 12, base_unit: 'Gläser' });
  await ins('articles', { company_id: other.id, sku: 'GEHEIM', name: 'Geheimware', unit: 'Karton', per_unit: 1, base_unit: 'Stück' });
  const image = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300e3)]).toString('base64');
  assert.strictEqual((await mia('POST', '/api/app/count', { image })).status, 403, 'aus, bis der Inhaber es einschaltet');
  assert.strictEqual((await mia('PUT', '/api/app/photo-ai', { on: true })).status, 403);
  ok(await chef('PUT', '/api/app/photo-ai', { on: true }));
  assert.strictEqual((await chef.home()).photoAi.on, false, 'ohne Schlüssel bleibt es aus');
  assert.strictEqual((await mia('POST', '/api/app/count', { image })).status, 403);
  assert.strictEqual(calls.length, 0);
  process.env.ANTHROPIC_API_KEY = 'test'; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  assert.strictEqual((await mia.home()).photoAi.on, true);
  answer = { ware: [{ ref: 'A1', bezeichnung: 'Oliven', gebinde: 'Karton', anzahl: 14, sicher: false }, { ref: 'A99', bezeichnung: 'Eimer', gebinde: 'Eimer', anzahl: 2, sicher: true }, { ref: '', bezeichnung: 'x', gebinde: '', anzahl: -3, sicher: true }], verdeckt: true, hinweis: 'Hintere Reihe verdeckt' };
  process.env.AI_MONTHLY_LIMIT_USD = '0.2'; // die Größe der Bilddatei darf das Limit nicht aufbrauchen
  const c = ok(await mia('POST', '/api/app/count', { image, article_id: art.id }));
  assert.deepStrictEqual(c.items.map(x => [x.article_id, x.name, x.count, x.sure]), [[art.id, 'Oliven', 14, false], [null, 'Eimer', 2, true]]);
  assert.strictEqual(c.hidden, true);
  const sent = JSON.stringify(calls[0]);
  assert.ok(sent.includes('OL-1') && !sent.includes('GEHEIM') && !sent.includes('mia'));
  assert.deepStrictEqual((await db.q('SELECT purpose, status FROM ai_runs')).rows, [{ purpose: 'foto-zaehlen', status: 'fertig' }]);
  assert.strictEqual((await db.q('SELECT 1 FROM photos')).rowCount, 0, 'das Foto wird nicht gespeichert');
  assert.strictEqual((await mia('POST', '/api/app/count', { image: 'data:image/jpeg;base64,AAAA' })).status, 400);
  await db.q('UPDATE companies SET is_demo=false WHERE id=$1', [co.id]);
  assert.strictEqual((await mia('POST', '/api/app/count', { image })).status, 403, 'echte Firma erst nach Freigabe');
  assert.strictEqual(calls.length, 1);
});
