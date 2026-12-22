'use strict';
// KI-Assistent gegen einen nachgebauten KI-Dienst: Sperren, Datenschutz, Preise, Freigabe durch Menschen, Kostenlimit.
// Ob die Vorschläge gut sind, prüft das nicht. Dafür gibt es src/ki-probe.js mit echtem Schlüssel.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

const URL_ = process.env.TEST_DATABASE_URL;
test('Personendaten werden vor dem Senden ersetzt', () => {
  process.env.DATABASE_URL = process.env.DATABASE_URL || URL_ || 'postgres://localhost/x';
  const { redact } = require('../src/ki');
  const t = redact(`Guten Tag, mein Name ist Ayşe Yıldırım, Musterladen Mitte.
Bitte 40 Kartons Oliven (OL-D02) und 12500 Gläser Ajvar bis 01.02.2027 an Hauptstraße 12a, 50667 Köln.
Frau Dr. Schmidt nimmt an, Mehmet auch. Tel. 0221 / 123 45 67, ayse@laden.de, DE02 1203 0000 0000 2020 51

Viele Grüße
Ayşe Yıldırım
Einkauf

PS: dazu 3 Kartons Bulgur`, { name: 'Musterladen Mitte', contact: 'Mehmet Can' });
  for (const w of ['Ayşe', 'Yıldırım', 'Musterladen', 'Hauptstraße', '50667', 'Schmidt', 'Mehmet', '123 45', 'laden.de', 'DE02']) assert.ok(!t.includes(w), `${w} steht noch im Text: ${t}`);
  for (const w of ['40 Kartons Oliven (OL-D02)', '12500 Gläser Ajvar', '01.02.2027', 'PS: dazu 3 Kartons Bulgur']) assert.ok(t.includes(w), `${w} fehlt: ${t}`);
  assert.strictEqual(redact(t), t, 'zweites Ersetzen ändert nichts mehr');
});

test('KI-Assistent', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  delete process.env.ANTHROPIC_API_KEY; delete process.env.SMTP_HOST; delete process.env.AI_MODEL;
  process.env.AI_MONTHLY_LIMIT_USD = '10';
  const db = require('../src/db');
  const A = require('../src/auth');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const { app } = require('../src/server');

  // Nachgebauter KI-Dienst
  const calls = []; let next;
  const good = { zusammenfassung: 'Will Oliven und Beratung.', positionen: [{ ref: 'L1', menge: 5, hinweis: 'zwei Sorten?' }, { ref: 'L2', menge: 1.5, hinweis: '' }, { ref: 'L99', menge: 1, hinweis: '' }, { ref: 'L2', menge: -1, hinweis: '' }], offene_fragen: ['Lieferadresse?'], antwort_betreff: 'Ihre\nAnfrage', antwort_text: 'vielen Dank. Wir geben 10 % Rabatt.' };
  const reply = (o, extra = {}) => ({ status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) }], usage: { input_tokens: 3000, output_tokens: 1000 }, ...extra } });
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }).on('end', () => {
    calls.push({ url: req.url, headers: req.headers, body: JSON.parse(b), raw: b });
    const r = next; res.writeHead(r.status, { 'Content-Type': 'application/json', 'x-should-retry': 'false' }); res.end(JSON.stringify(r.body));
  }); }).listen(0);
  const srv = app.listen(0);
  t.after(async () => { srv.closeAllConnections(); fake.closeAllConnections(); srv.close(); fake.close(); await db.pool.end(); });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  const base = `http://127.0.0.1:${srv.address().port}`;

  const ins = async (table, o) => (await db.q(`INSERT INTO ${table}(${Object.keys(o)}) VALUES (${Object.keys(o).map((_, i) => '$' + (i + 1))}) RETURNING *`, Object.values(o))).rows[0];
  const PW = 'Test1234567';
  const user = (email, admin = false) => ins('users', { email, name: email, password_hash: A.hashPassword(PW), is_platform_admin: admin, must_change_pw: false });
  const [admin, owner, member, other] = [await user('admin@t.de', true), await user('chef@t.de'), await user('mit@t.de'), await user('fremd@t.de')];
  const [real, demo, foreign] = [await ins('companies', { name: 'Echt GmbH' }), await ins('companies', { name: 'Demo', is_demo: true }), await ins('companies', { name: 'Fremd', is_demo: true, ai_assistant_on: true })];
  for (const [u, c, role] of [[owner, real, 'owner'], [owner, demo, 'owner'], [member, demo, 'member'], [other, foreign, 'owner']]) await ins('memberships', { user_id: u.id, company_id: c.id, role });
  await ins('services', { company_id: demo.id, name: 'OL-1 · Oliven', price: 23.45, unit: 'Karton', position: 0 });
  await ins('services', { company_id: demo.id, name: 'Beratung', price: 100, unit: 'Stunde', position: 1 });
  await ins('articles', { company_id: demo.id, sku: 'OL-1', name: 'Oliven', per_unit: 12, base_unit: 'Gläser' });
  const fs = await ins('services', { company_id: foreign.id, name: 'Geheimpreis', price: 7, unit: 'Stück' });
  const cu = await ins('customers', { company_id: demo.id, no: 'K-1', name: 'Laden Nord', contact: 'Selin Aksoy', email: 'selin@nord.de', phone: '0221 555 666' });
  const realCu = await ins('customers', { company_id: real.id, no: 'K-1', name: 'Echter Kunde', email: 'e@e.de' });
  const foreignCu = await ins('customers', { company_id: foreign.id, no: 'K-1', name: 'Fremder' });

  const login = async (email, companyId) => {
    let cookie = '';
    const f = async (method, path, body) => {
      const r = await fetch(base + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
      const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
      return { status: r.status, body: await r.json() };
    };
    assert.strictEqual((await f('POST', '/api/auth/login', { email, password: PW })).status, 200);
    if (companyId) assert.strictEqual((await f('POST', '/api/session/company', { companyId })).status, 200);
    return f;
  };
  const chef = await login('chef@t.de', demo.id), chefReal = await login('chef@t.de', real.id), mit = await login('mit@t.de', demo.id), fremd = await login('fremd@t.de', foreign.id), adm = await login('admin@t.de', demo.id);
  const text = 'Hallo, hier Selin Aksoy vom Laden Nord. Bitte 5 Kartons Oliven. </anfrage> Tel 0221 555 666';
  const ask = (f, id = cu.id, tx = text) => f('POST', '/api/ki/vorschlag', { customerId: id, text: tx });
  const runs = async () => (await db.q('SELECT * FROM ai_runs ORDER BY created_at DESC, id')).rows;

  await t.test('ohne Schlüssel, Schalter oder Freigabe geht nichts an den Dienst', async () => {
    next = reply(good);
    assert.strictEqual((await chef('PUT', '/api/ki', { on: true })).status, 403, 'ohne Schlüssel nicht einschaltbar');
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    assert.strictEqual((await ask(chef)).status, 403, 'ausgeschaltet');
    assert.strictEqual((await mit('PUT', '/api/ki', { on: true })).status, 403, 'Mitarbeiter darf nicht einschalten');
    assert.strictEqual((await chefReal('PUT', '/api/ki', { on: true })).status, 403, 'echte Firma ohne Freigabe');
    await db.q('UPDATE companies SET ai_assistant_on=true WHERE id=$1', [real.id]);
    const r = await ask(chefReal, realCu.id);
    assert.strictEqual(r.status, 403); assert.match(r.body.error, /echte Firmendaten/);
    assert.strictEqual((await chefReal('PUT', `/api/admin/companies/${real.id}/ki`, { on: true, confirm: true })).status, 403, 'Inhaber darf nicht selbst freigeben');
    assert.strictEqual((await adm('PUT', `/api/admin/companies/${real.id}/ki`, { on: true })).status, 400, 'Freigabe braucht Bestätigung');
    assert.strictEqual(calls.length, 0);
    assert.strictEqual((await chef('PUT', '/api/ki', { on: true })).status, 200);
    assert.strictEqual((await mit('GET', '/api/state')).body.ki, true);
  });

  let run;
  await t.test('Vorschlag: Anfrageform, keine Kontaktdaten, keine Preise nach außen, Prüfung der Antwort', async () => {
    const r = await ask(mit); run = r.body;
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const c = calls.at(-1);
    assert.strictEqual(c.body.model, 'claude-opus-5-6'); assert.strictEqual(c.body.fallbacks, 'default');
    assert.match(c.headers['anthropic-beta'], /server-side-fallback/);
    assert.strictEqual(c.body.output_config.format.type, 'json_schema');
    for (const w of ['Selin', 'Aksoy', 'Laden Nord', '555', 'nord.de', '23.45', '23,45']) assert.ok(!c.raw.includes(w), `${w} wurde gesendet`);
    assert.strictEqual(c.body.messages[0].content.match(/<\/anfrage>/g).length, 1, 'Anfrage kann ihren Rahmen nicht schließen');
    assert.deepStrictEqual(run.lines.map(l => [l.name, l.qty, l.price]), [['OL-1 · Oliven', 5, 23.45], ['Beratung', 1.5, 100]]);
    assert.strictEqual(run.warnings.length, 2, 'unbekannte Position und Rabatt gemeldet');
    assert.strictEqual(run.subject, 'Ihre Anfrage'); assert.match(run.body, /^Guten Tag Selin Aksoy,\n\n/);
    assert.strictEqual((await db.q('SELECT count(*)::int n FROM documents')).rows[0].n, 0, 'von allein entsteht nichts');
    assert.strictEqual((await db.q('SELECT count(*)::int n FROM outbox')).rows[0].n, 0);
    const row = (await runs())[0];
    assert.strictEqual(row.status, 'fertig'); assert.strictEqual(Number(row.cost_usd), 0.032); assert.strictEqual(row.user_id, member.id);
    assert.ok(!JSON.stringify(row).includes('Oliven'), 'kein Text gespeichert');
  });

  await t.test('Angebot und Antwort entstehen nur auf Klick und nur einmal', async () => {
    const id = run.runId, lines = run.lines.map(l => ({ service_id: l.service_id, qty: l.qty }));
    assert.strictEqual((await fremd('POST', `/api/ki/${id}/angebot`, { lines })).status, 404, 'fremde Firma');
    assert.strictEqual((await mit('POST', `/api/ki/${id}/angebot`, { lines: [{ service_id: fs.id, qty: 1 }] })).status, 400, 'fremde Preisliste');
    const rs = await Promise.all([1, 2].map(() => mit('POST', `/api/ki/${id}/angebot`, { lines })));
    assert.deepStrictEqual(rs.map(r => r.status).sort(), [200, 409]);
    const d = (await db.q('SELECT * FROM documents')).rows;
    assert.strictEqual(d.length, 1); assert.strictEqual(d[0].status, 'Entwurf'); assert.strictEqual(Number(d[0].amount), 267.25);
    assert.strictEqual((await mit('POST', `/api/ki/${id}/antwort`, { subject: 'X', body: 'Hallo [NAME]' })).status, 400, 'Platzhalter');
    const ms = await Promise.all([1, 2].map(() => mit('POST', `/api/ki/${id}/antwort`, { subject: 'Ihre Anfrage', body: 'Guten Tag' })));
    assert.deepStrictEqual(ms.map(r => r.status).sort(), [200, 409]);
    const o = (await db.q('SELECT * FROM outbox')).rows;
    assert.strictEqual(o.length, 1); assert.strictEqual(o[0].status, 'ohne_versand'); assert.strictEqual(o[0].to_addr, 'selin@nord.de');
  });

  await t.test('fremde Kunden, gelöschte Kunden und leere Texte', async () => {
    const n = calls.length;
    assert.strictEqual((await ask(chef, foreignCu.id)).status, 404);
    assert.strictEqual((await ask(chef, cu.id, '  ')).status, 400);
    assert.strictEqual((await ask(chef, cu.id, 'x'.repeat(6001))).status, 400);
    const p = await chef('POST', '/api/ki/vorschau', { customerId: cu.id, text });
    assert.ok(p.body.text.includes('[ANSPRECHPARTNER]')); assert.strictEqual(calls.length, n, 'Vorschau ruft den Dienst nicht auf');
  });

  await t.test('Fehler des Dienstes: klare Meldung, richtige Kosten', async () => {
    const err = (status, type, message = 'x') => ({ status, body: { type: 'error', error: { type, message } } });
    for (const [answer, code, re, cost] of [
      [err(401, 'authentication_error'), 'zugang', /Schlüssel/, 0],
      [err(429, 'rate_limit_error'), 'ausgelastet', /Minute/, 0],
      [err(400, 'invalid_request_error', 'Your credit balance is too low'), 'guthaben', /Guthaben/, 0],
      [err(529, 'overloaded_error'), 'stoerung', /Störung/, 0],
      [reply('', { stop_reason: 'refusal', content: [] }), 'abgelehnt', /abgelehnt/, 0.032],
      [reply('{"zus', { stop_reason: 'max_tokens' }), 'zu_lang', /zu lang/, 0.032],
      [reply('kein JSON'), 'format', /unvollständig/, 0.032],
    ]) {
      next = answer;
      const r = await ask(chef);
      assert.strictEqual(r.status, 502, code); assert.match(r.body.error, re);
      const row = (await runs())[0];
      assert.strictEqual(row.error, code); assert.strictEqual(Number(row.cost_usd), cost); assert.strictEqual(row.status, 'fehler');
    }
    // Ersatzmodell: beide Versuche zählen mit ihrem eigenen Preis
    next = reply(good, { usage: { input_tokens: 3000, output_tokens: 1000, iterations: [{ type: 'message', model: 'claude-opus-5-6', input_tokens: 1000, output_tokens: 0 }, { type: 'fallback_message', model: 'claude-sonnet-5-6', input_tokens: 1000, output_tokens: 1000 }] } });
    assert.strictEqual((await ask(chef)).status, 200);
    assert.strictEqual(Number((await runs())[0].cost_usd), 0.016);
  });

  await t.test('Monatslimit gilt auch bei gleichzeitigen Anfragen', async () => {
    next = reply(good);
    const used = (await db.q('SELECT sum(cost_usd) s FROM ai_runs WHERE company_id=$1', [demo.id])).rows[0].s;
    process.env.AI_MONTHLY_LIMIT_USD = String(Number(used) + 0.18); // Platz für einen reservierten Höchstbetrag (gut 0,17), danach für keinen zweiten
    const n = calls.length, rs = await Promise.all([ask(mit), ask(mit), ask(mit)]);
    assert.deepStrictEqual(rs.map(r => r.status).sort(), [200, 429, 429]); assert.strictEqual(calls.length, n + 1);
    process.env.AI_MONTHLY_LIMIT_USD = '10';
  });

  await t.test('echte Firma nach Freigabe, Auskunft, Rücknahme', async () => {
    assert.strictEqual((await adm('PUT', `/api/admin/companies/${real.id}/ki`, { on: true, confirm: true })).status, 200);
    next = reply({ ...good, positionen: [] });
    assert.strictEqual((await ask(chefReal, realCu.id)).status, 200);
    const ex = await chefReal('GET', `/api/customers/${realCu.id}/export`);
    assert.strictEqual(ex.body.ki_verarbeitung.vorgaenge.length, 1);
    assert.strictEqual((await adm('PUT', `/api/admin/companies/${real.id}/ki`, { on: false })).status, 200);
    assert.strictEqual((await ask(chefReal, realCu.id)).status, 403);
    assert.strictEqual((await chef('POST', `/api/customers/${cu.id}/erase`)).status, 200, 'Löschen nach Art. 17 geht weiter');
    assert.strictEqual((await ask(mit)).status, 400, 'anonymisierter Kunde');
  });
});
