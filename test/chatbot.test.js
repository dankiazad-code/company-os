'use strict';
// Website-Chatbot: Antworten nach Regeln, KI-Stufe gegen einen nachgebauten Dienst, Anfragen, Mandantentrennung.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const URL_ = process.env.TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const Bot = require('../src/chatbot');

const co = { id: 'x', name: 'Testfirma', preset: 'lebensmittel', is_demo: true, phone: '0221 1', email: 'i@t.de' };
test('Regeln finden die passende Antwort und raten nicht', () => {
  const entries = Bot.suggestionsFor(co);
  const says = t => Bot.answerByRules(co, entries, t);
  for (const [frage, erwartet] of [
    ['Ab welcher Menge liefern Sie?', /10 Kartons/], ['wie hoch ist die mindestbestellmenge', /10 Kartons/], ['Mindestbestelmenge?', /10 Kartons/],
    ['Kann man bei euch Palettenplätze mieten?', /Palettenplätze monatlich/], ['Ist die Ware halal?', /zertifiziert/], ['lieferzeit', /drei Werktagen/],
    ['Ist eure Ware halal?', /zertifiziert/], ['Verkaufen Sie auch an Privatpersonen?', /nur Händler/],
  ]) assert.match(says(frage).text, erwartet, frage);
  for (const frage of ['Wie wird das Wetter morgen?', 'Wer hat die Weltmeisterschaft gewonnen?', 'Bieten Sie eine Ausbildung an?']) {
    const r = says(frage);
    assert.ok(r.offer && r.open, `ehrlich keine Antwort: ${frage} -> ${r.text}`);
  }
  assert.ok(says('Hallo').chips.length, 'Begrüßung bietet Fragen an');
  assert.ok(says('Ich möchte mit einem Mitarbeiter sprechen').offer);
  assert.ok(Bot.suggestionsFor({ ...co, is_demo: false }).every(x => x.answer === ''), 'echte Firmen bekommen keine erfundenen Antworten');
});
test('Offene Fragen enthalten keine Kontaktdaten', () => {
  assert.strictEqual(Bot.redact('Ruf 0221 / 123 456 oder a.b@c.de an, Halle 12'), 'Ruf [Nummer] oder [E-Mail] an, Halle 12');
});

test('Chat von der Pflege bis zur Anfrage', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const A = require('../src/auth');
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ('admin@t.de','Admin',$1,true,false)`, [A.hashPassword('Admin123456')]);
  const { app } = require('../src/server');
  const srv = app.listen(0), B = `http://127.0.0.1:${srv.address().port}`;

  // Nachgebauter KI-Dienst
  let seen = [], mode = 'ok';
  const ai = http.createServer((req, res) => {
    let raw = ''; req.on('data', d => { raw += d; }); req.on('end', () => {
      seen.push(JSON.parse(raw));
      if (mode === 'kaputt') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"type":"error","error":{"type":"invalid_request_error","message":"x"}}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 },
        content: [{ type: 'text', text: JSON.stringify({ answer: 'KI-Antwort', known: mode !== 'unbekannt', offer_contact: false }) }] }));
    });
  }).listen(0);
  t.after(async () => { delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_BASE_URL; srv.close(); srv.closeAllConnections(); ai.close(); ai.closeAllConnections(); await db.pool.end(); });

  const client = () => {
    let cookie = '';
    return async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const ct = r.headers.get('content-type') || '';
      return { status: r.status, headers: r.headers, body: ct.includes('json') ? await r.json() : await r.text() };
    };
  };
  const admin = client(), web = client();
  await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });
  const login = async (name, email) => {
    const f = (await admin('POST', '/api/admin/companies', { name, ownerName: 'Chef', ownerEmail: email })).body, c = client();
    await c('POST', '/api/auth/login', { email, password: f.tempPassword });
    await c('POST', '/api/me/password', { current: f.tempPassword, next: 'NeuesPasswort1' });
    return c;
  };
  const o1 = await login('Firma <Eins>', 'eins@t.de'), o2 = await login('Firma Zwei', 'zwei@t.de');
  const key = (await o1('GET', '/api/state')).body.company.public_key;
  const ask = (text, c = web) => c('POST', `/api/public/chat/${key}`, { messages: [{ role: 'user', text }] });

  // Aus: Besucher sehen nichts, die eigene Firma sieht die Vorschau, eine andere nicht
  assert.strictEqual((await web('GET', `/c/${key}`)).status, 404);
  assert.strictEqual((await web('GET', `/api/public/chat/${key}`)).status, 404);
  assert.strictEqual((await ask('Hallo')).status, 404);
  assert.strictEqual((await o1('GET', `/c/${key}`)).status, 200);
  assert.strictEqual((await o2('GET', `/c/${key}`)).status, 404);

  const answers = [{ question: 'Ab welcher Menge liefern Sie?', keywords: 'Mindestbestellmenge', answer: 'Ab 5 Kartons.' }, { question: 'Haben Sie Bio-Ware?', keywords: 'Bio', answer: '' }];
  assert.strictEqual((await o1('PUT', '/api/chatbot', { enabled: true, privacy_url: 'javascript:alert(1)', answers })).status, 400);
  assert.strictEqual((await o1('PUT', '/api/chatbot', { enabled: true, answers })).status, 200);
  assert.strictEqual((await web('PUT', '/api/chatbot', { enabled: false })).status, 401);

  const page = await web('GET', `/c/${key}`);
  assert.strictEqual(page.status, 200);
  assert.ok(!page.body.includes('Firma <Eins>'), 'Firmenname ist maskiert');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors \*/);
  assert.match((await web('GET', '/')).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.ok(!page.body.includes('Bio-Ware'), 'unbeantwortete Vorlage erscheint nicht');

  assert.strictEqual((await ask('Mindestbestellmenge?')).body.text, 'Ab 5 Kartons.');
  await ask('haben sie Parkplätze? ruf 0221 123456 an');
  const none = (await ask('Haben Sie Parkplätze? Ruf 0221 123456 an')).body;
  assert.ok(none.offer);
  assert.deepStrictEqual((await o1('GET', '/api/chatbot')).body.open.map(x => x.text), ['Haben Sie Parkplätze? Ruf [Nummer] an']);
  assert.strictEqual((await o2('GET', '/api/chatbot')).body.open.length, 0);

  // Anfrage nur mit Einwilligung
  const lead = b => web('POST', `/api/public/chat/${key}/lead`, { name: 'Ayşe Demir', company: 'Markt Demir', email: 'a@markt.de', messages: [{ role: 'user', text: 'Mindestbestellmenge?' }], ...b });
  assert.strictEqual((await lead({})).status, 400);
  assert.strictEqual((await lead({ consent: true, message: 'Bitte Preisliste' })).status, 200);
  const cu = (await o1('GET', '/api/state')).body.customers;
  assert.strictEqual(cu.length, 1);
  assert.strictEqual(cu[0].name, 'Markt Demir');
  assert.match(cu[0].note, /Bitte Preisliste[\s\S]*Mindestbestellmenge\?/);
  assert.strictEqual((await o2('GET', '/api/state')).body.customers.length, 0);

  // KI: ohne Freigabe der Firma nie, danach nur mit den Angaben der Firma, bei Störung feste Antwort
  process.env.ANTHROPIC_API_KEY = 'test'; process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${ai.address().port}`;
  await o1('PUT', '/api/chatbot', { enabled: true, ai_enabled: true, answers });
  assert.strictEqual((await ask('Mindestbestellmenge?')).body.text, 'Ab 5 Kartons.');
  assert.strictEqual(seen.length, 0, 'echte Firma ohne Freigabe sendet nichts');
  assert.ok(!(await web('GET', `/c/${key}`)).body.includes('Anthropic'));
  await db.q('UPDATE companies SET ai_live_ok_at=now() WHERE public_key=$1', [key]);
  assert.ok((await web('GET', `/c/${key}`)).body.includes('Anthropic'), 'Hinweis auf den KI-Dienst');
  assert.strictEqual((await ask('Was ist die kleinste Bestellung?')).body.text, 'KI-Antwort');
  assert.match(seen[0].system, /Ab 5 Kartons\./);
  assert.ok(!seen[0].system.includes('Ayşe'), 'keine Kundendaten an den KI-Dienst');
  mode = 'unbekannt';
  assert.ok((await ask('Gibt es einen Parkplatz?')).body.offer);
  mode = 'kaputt';
  assert.strictEqual((await ask('Mindestbestellmenge?')).body.text, 'Ab 5 Kartons.');
  // Der Chatbot verbraucht höchstens das halbe Monatslimit der Firma
  mode = 'ok'; const n = seen.length;
  await db.q(`INSERT INTO ai_runs(company_id, purpose, model, status, cost_usd) SELECT id, 'chatbot', 'x', 'fertig', 5.01 FROM companies WHERE public_key=$1`, [key]);
  assert.strictEqual((await ask('Mindestbestellmenge?')).body.text, 'Ab 5 Kartons.');
  assert.strictEqual(seen.length, n);

  // Missbrauch: Verlauf wird gekürzt, zu viele Fragen werden gebremst
  assert.strictEqual(Bot.cleanHistory(Array(50).fill({ role: 'user', text: 'x'.repeat(9999) })).length, 12);
  let last; for (let i = 0; i < 31; i++) last = await ask('Hallo');
  assert.strictEqual(last.status, 429);
});
