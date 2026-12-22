'use strict';
// Automatische Rechnung nach Zustellung, Zahlungsziel, Teilzahlungen und Mahnstufen gegen eine echte PostgreSQL-Datenbank.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const URL_ = process.env.TEST_DATABASE_URL;
test('Rechnungen und Mahnungen', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  const A = require('../src/auth');
  const ops = require('../src/ops');
  const DAY = 864e5, ago = n => new Date(Date.now() - n * DAY);
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  let srv;
  t.after(async () => { if (srv) srv.close(); await db.pool.end(); });
  const one = async (sql, args) => (await db.q(sql, args)).rows[0];

  await t.test('Migration übernimmt alte Zahlungen und Mahnstände', async () => {
    await db.q('CREATE TABLE schema_version (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const f of ['001_schema.sql', '002_invoice_outbox.sql', '003_lager.sql', '004_positionen.sql']) {
      await db.q(fs.readFileSync(path.join(__dirname, '..', 'db', f), 'utf8'));
      await db.q('INSERT INTO schema_version(file) VALUES ($1)', [f]);
    }
    const co = await one(`INSERT INTO companies(name) VALUES ('Alt') RETURNING id`);
    const cu = await one(`INSERT INTO customers(company_id, no, name) VALUES ($1,'K-1','Alt') RETURNING id`, [co.id]);
    for (const [no, status, reminded, second] of [['A', 'bezahlt', 0, false], ['B', 'offen', 1, false], ['C', 'offen', 2, true], ['D', 'offen', 0, false]]) {
      await db.q(`INSERT INTO documents(company_id, no, type, customer_id, service, amount, gross, status, due, reminded, second_dun, paid_at) VALUES ($1,$2,'Rechnung',$3,'x',100,119,$4,now(),$5,$6,CASE WHEN $4='bezahlt' THEN now() END)`,
        [co.id, no, cu.id, status, reminded, second]);
    }
    await db.migrate();
    const rows = (await db.q('SELECT no, paid, reminded, dun_at IS NOT NULL AS dunned FROM documents ORDER BY no')).rows;
    assert.deepStrictEqual(rows.map(r => [r.no, r.paid, r.reminded, r.dunned]), [['A', 119, 0, false], ['B', 0, 1, true], ['C', 0, 3, true], ['D', 0, 0, false]]);
    assert.strictEqual((await one('SELECT sum(amount) AS n FROM payments')).n, 119);
  });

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
  const mk = async n => { const r = ok(await admin('POST', '/api/admin/companies', { name: 'Firma ' + n, ownerName: 'Chef', ownerEmail: n + '@t.de' })); return [r.companyId, await client(n + '@t.de', r.tempPassword, 'NeuesPasswort1')]; };
  const [coId, o] = await mk('eins');
  const [, other] = await mk('zwei');
  const mem = ok(await o('POST', '/api/users', { name: 'Mit', email: 'mit@t.de', role: 'member' }));
  const m = await client('mit@t.de', mem.tempPassword, 'NeuesPasswort1');
  const state = async () => ok(await o('GET', '/api/state'));
  const doc = async id => (await state()).documents.find(d => d.id === id);
  const co = () => one('SELECT * FROM companies WHERE id=$1', [coId]);
  const tick = async (now = new Date()) => { const c0 = await co(); return db.tx(c => ops.runTimedRules(c, { company: c0, user: null }, now)); };
  const mails = async id => (await db.q('SELECT subject, body FROM outbox WHERE document_id=$1 AND flow=7 ORDER BY created_at', [id])).rows;
  const billing = { pay_days: 30, dun_days1: 3, dun_days2: 14, dun_days3: 28, dun_fee2: 5, dun_fee3: 10, dun_interest: 10 };
  const anna = ok(await o('POST', '/api/customers', { name: 'Anna GmbH', email: 'a@kunde.de', street: 'Weg 1', city: 'Köln' }));
  const post = ok(await o('POST', '/api/customers', { name: 'Ohne Mail', street: 'Weg 2', city: 'Köln', pay_days: 7 }));
  // Rechnung mit Datum in der Vergangenheit
  const invoice = async (cid, days, price = 100) => db.tx(async c => {
    const c0 = await co(), cu = await ops.getCustomer(c, coId, cid);
    return ops.createDoc(c, { company: c0, user: null }, 'Rechnung', cu, { service: 'Beratung', qty: 1, price, status: 'offen', at: ago(days) });
  });

  await t.test('Einstellungen: nur Inhaber, Grenzen geprüft', async () => {
    fails(await m('PUT', '/api/billing', billing), 403, /Inhaber/);
    fails(await o('PUT', '/api/billing', { ...billing, dun_days2: 2 }), 400, /später/);
    fails(await o('PUT', '/api/billing', { ...billing, dun_fee2: -1 }), 400, /Gebühr/);
    fails(await o('PUT', '/api/billing', { ...billing, pay_days: '' }), 400, /Zahlungsziel/);
    ok(await o('PUT', '/api/billing', billing));
  });

  await t.test('Zahlungsziel der Firma und des Kunden', async () => {
    const a = await invoice(anna.id, 0), b = await invoice(post.id, 0);
    assert.strictEqual(Math.round((a.due - a.date) / DAY), 30);
    assert.strictEqual(Math.round((b.due - b.date) / DAY), 7);
    // Formulare ohne das Feld lassen das Zahlungsziel stehen, ein leeres Feld löscht es
    ok(await o('PUT', `/api/customers/${post.id}`, { name: 'Ohne Mail', street: 'Weg 2', city: 'Köln' }));
    assert.strictEqual((await one('SELECT pay_days FROM customers WHERE id=$1', [post.id])).pay_days, 7);
    fails(await o('PUT', `/api/customers/${post.id}`, { name: 'Ohne Mail', pay_days: 999 }), 400, /Zahlungsziel/);
  });

  await t.test('Erinnerung von selbst, Mahnungen nur nach Freigabe, je Stufe einmal', async () => {
    const d = await invoice(anna.id, 32); // seit 2 Tagen überfällig
    await tick();
    assert.strictEqual((await mails(d.id)).length, 0, 'am 2. Tag noch nichts');
    await tick(ago(-1));
    await tick(ago(-1));
    assert.deepStrictEqual((await mails(d.id)).map(x => x.subject), [`Zahlungserinnerung zu Rechnung ${d.no}`]);
    await tick(ago(-60));
    assert.strictEqual((await mails(d.id)).length, 1, 'ohne Freigabe geht keine Mahnung raus');
    fails(await o('POST', `/api/documents/${d.id}/dunning`, {}), 409, /nicht fällig/);

    // 20 Tage überfällig: 1. Mahnung mit Gebühr und Zinsen
    await db.q(`UPDATE documents SET due=$2, dun_at=$3 WHERE id=$1`, [d.id, ago(20), ago(6)]);
    assert.strictEqual((await doc(d.id)).dun_next, 0, 'erst 6 Tage seit der Erinnerung');
    await db.q(`UPDATE documents SET dun_at=$2 WHERE id=$1`, [d.id, ago(8)]);
    assert.strictEqual((await doc(d.id)).dun_next, 2);
    const p = ok(await o('GET', `/api/documents/${d.id}/dunning`));
    assert.match(p.warning, /nicht versendet/);
    assert.match(p.body, /Mahngebühren: 5,00/);
    assert.match(p.body, /Verzugszinsen: 0,65/); // 119 × 10 % × 20 / 365
    assert.match(p.body, /Bitte überweisen Sie 124,65/);
    fails(await o('POST', `/api/documents/${d.id}/dunning`, { level: 3 }), 409, /nicht fällig/);
    const both = await Promise.all([1, 2].map(() => o('POST', `/api/documents/${d.id}/dunning`, { level: 2 })));
    assert.deepStrictEqual(both.map(r => r.status).sort(), [200, 409], 'Doppelklick ergibt eine Mahnung');
    const letter = ok(await o('GET', `/mahnung/${both.find(r => r.status === 200).body.dunningId}`));
    assert.match(letter, /1\. Mahnung/); assert.match(letter, /124,65/);

    // 2. Mahnung: Gebühren summieren sich, Zinsen werden neu gerechnet; danach ist Schluss
    await db.q(`UPDATE documents SET due=$2, dun_at=$3 WHERE id=$1`, [d.id, ago(30), ago(10)]);
    assert.match(ok(await o('GET', `/api/documents/${d.id}/dunning`)).body, /Mahngebühren: 15,00[\s\S]*Verzugszinsen: 0,98/);
    ok(await o('POST', `/api/documents/${d.id}/dunning`, { level: 3 }));
    await db.q(`UPDATE documents SET due=$2, dun_at=$3 WHERE id=$1`, [d.id, ago(90), ago(60)]);
    assert.strictEqual((await doc(d.id)).dun_next, 0);
  });

  await t.test('Kunde ohne E-Mail: keine stille Erinnerung, sondern Brief nach Freigabe', async () => {
    const d = await invoice(post.id, 12);
    await tick();
    const s = await doc(d.id);
    assert.deepStrictEqual([s.reminded, s.dun_next], [0, 1]);
    assert.match(ok(await o('POST', `/api/documents/${d.id}/dunning`, { level: 1 })).message, /per Post/);
    assert.strictEqual((await doc(d.id)).dunnings[0].mailed, false);
  });

  await t.test('Teilzahlung: gemahnt wird nur der Rest, volle Zahlung beendet das Mahnen', async () => {
    const d = await invoice(anna.id, 60), pay = (amount, date) => o('POST', `/api/documents/${d.id}/payment`, { amount, date });
    fails(await pay(0), 400, /größer als 0/);
    fails(await pay(500), 400, /höher/);
    fails(await pay(10, '2999-01-01'), 400, /Zukunft/);
    fails(await pay(10, '2000-01-01'), 400, /vor dem Rechnungsdatum/);
    fails(await pay(10, '2026-02-31x'), 400, /ungültig/);
    ok(await pay(19));
    await tick();
    assert.match((await mails(d.id))[0].body, /Offener Rechnungsbetrag: 100,00/);
    ok(await pay(100));
    let s = await doc(d.id);
    assert.deepStrictEqual([s.status, s.paid, s.payments.length], ['bezahlt', 119, 2]);
    assert.strictEqual((await pay(1)).status, 409);
    // Fehlbuchung zurücknehmen: nur Inhaber
    fails(await m('DELETE', `/api/payments/${s.payments[1].id}`), 403, /Inhaber/);
    ok(await o('DELETE', `/api/payments/${s.payments[1].id}`));
    s = await doc(d.id);
    assert.deepStrictEqual([s.status, s.paid, s.paid_at], ['offen', 19, null]);
    ok(await o('POST', `/api/documents/${d.id}/action`, { action: 'pay' })); // bucht den ganzen Rest
    assert.strictEqual((await doc(d.id)).paid, 119);
    assert.match(ok(await o('POST', `/api/documents/${(await invoice(anna.id, 0)).id}/payment`, { amount: 119 })).message, /Bezahlt/);
  });

  await t.test('Mahnstopp und ausgeschaltetes Mahnwesen', async () => {
    const d = await invoice(anna.id, 60), hold = f => o('POST', `/api/documents/${d.id}/hold`, f);
    fails(await hold({ hold: true }), 400, /Grund/);
    ok(await hold({ hold: true, note: 'Reklamation' }));
    await tick();
    assert.strictEqual((await mails(d.id)).length, 0);
    ok(await hold({ hold: false }));
    ok(await o('PUT', '/api/flows/7', { enabled: false }));
    await tick();
    assert.deepStrictEqual([(await mails(d.id)).length, (await doc(d.id)).dun_next], [0, 0]);
    ok(await o('PUT', '/api/flows/7', { enabled: true }));
    await tick();
    assert.strictEqual((await mails(d.id)).length, 1);
  });

  await t.test('Storno nach Teilzahlung weist auf das Geld hin', async () => {
    const d = await invoice(anna.id, 0);
    ok(await o('POST', `/api/documents/${d.id}/payment`, { amount: 50 }));
    assert.match(ok(await o('POST', `/api/documents/${d.id}/action`, { action: 'cancel' })).message, /50,00.*erstatten/);
    const p = await one('SELECT id FROM payments WHERE document_id=$1', [d.id]);
    fails(await o('DELETE', `/api/payments/${p.id}`), 409, /storniert/);
  });

  await t.test('Mandantentrennung', async () => {
    const d = await invoice(anna.id, 60), x = await one('SELECT id FROM dunnings WHERE company_id=$1 LIMIT 1', [coId]), p = await one('SELECT id FROM payments WHERE company_id=$1 LIMIT 1', [coId]);
    for (const [me, url, b] of [['POST', `/api/documents/${d.id}/payment`, { amount: 1 }], ['GET', `/api/documents/${d.id}/dunning`], ['POST', `/api/documents/${d.id}/dunning`, {}], ['POST', `/api/documents/${d.id}/hold`, { hold: true, note: 'x' }], ['DELETE', `/api/payments/${p.id}`], ['GET', `/mahnung/${x.id}`]]) {
      assert.strictEqual((await other(me, url, b)).status, 404, url);
    }
  });

  await t.test('Zustellung erzeugt die Rechnung, fehlende Pflichtangaben halten sie auf', async () => {
    const L = async (p, b) => ok(await o('POST', '/api/lager/' + p, b));
    const art = await L('articles', { sku: 'OL-1', name: 'Oliven', unit: 'Karton', per_unit: 12, base_unit: 'Gläser', price: 10 });
    const a1 = await L('locations', { code: 'A-1', name: 'Regal', kind: 'lager' }), v1 = await L('locations', { code: 'V-1', name: 'Tor', kind: 'versand' });
    const st = await L('staff', { name: 'Mira' });
    const po = await L('purchase-orders', { article_id: art.id, supplier: 'Hof', qty_units: 50 });
    await L(`purchase-orders/${po.id}/receive`, { location_id: a1.id, staff_id: st.id, qty_units: 50, batch: 'C1', best_before: '2030-01-01' });
    const deliver = async damaged => {
      const id = ok(await o('POST', '/api/orders', { customerId: anna.id, lines: [{ article_id: art.id, qty: 4 }] })).id;
      await L(`orders/${id}/allocate`, { from_loc: a1.id, to_loc: v1.id });
      const pick = await one('SELECT id FROM picks WHERE order_id=$1', [id]);
      await L(`picks/${pick.id}/confirm`, { staff_id: st.id, qty_units: 4 });
      await L(`picks/${pick.id}/delivery-note`, { staff_id: st.id });
      const dn = await one('SELECT id FROM delivery_notes WHERE order_id=$1', [id]), pl = await one('SELECT id FROM pick_lines WHERE pick_id=$1', [pick.id]);
      await L(`delivery-notes/${dn.id}/handover`, { staff_id: st.id, driver: 'Fahrer', packages: 4, tour: 'T' + id.slice(0, 5) });
      const r = await L(`delivery-notes/${dn.id}/delivered`, { received_by: 'Annahme', lines: [{ pick_line_id: pl.id, damaged, missing: 0 }] });
      return { id, dn: dn.id, message: r.message };
    };
    const inv = async id => (await db.q(`SELECT r.no, r.amount, r.status FROM documents r JOIN documents a ON a.no=r.from_no AND a.company_id=r.company_id WHERE a.id=$1 AND r.type='Rechnung'`, [id])).rows;
    // Firma ohne Anschrift und Steuernummer
    const w = await deliver(0);
    assert.match(w.message, /Rechnung wartet noch.*Steuernummer/);
    assert.strictEqual((await inv(w.id)).length, 0);
    assert.deepStrictEqual((await state()).billable, [w.id]);
    ok(await o('PUT', '/api/company', { name: 'Firma eins', street: 'Weg 1', zip: '50667', city: 'Köln', tax_no: '1/2', vat_rate: 7 }));
    ok(await o('POST', `/api/documents/${w.id}/action`, { action: 'finish' }));
    // vollständig: sofort berechnet
    const f = await deliver(0);
    assert.match(f.message, /Rechnung RE-.* automatisch erstellt/);
    assert.deepStrictEqual((await inv(f.id)).map(x => [x.amount, x.status]), [[40, 'offen']]);
    // Bruch: erst nach der Klärung und nur über die angenommene Menge
    const g = await deliver(1);
    assert.strictEqual((await inv(g.id)).length, 0);
    assert.match((await L(`delivery-notes/${g.dn}/clear`, { note: 'Bruch bestätigt' })).message, /automatisch erstellt/);
    assert.deepStrictEqual((await inv(g.id)).map(x => x.amount), [30]);
    assert.deepStrictEqual((await state()).billable, []);
    // Nach einem Storno entsteht nicht von selbst eine neue Rechnung
    const re = await one(`SELECT r.id FROM documents r WHERE r.no=$1 AND r.company_id=$2`, [(await inv(f.id))[0].no, coId]);
    ok(await o('POST', `/api/documents/${re.id}/action`, { action: 'cancel' }));
    await tick(ago(-3));
    assert.strictEqual((await inv(f.id)).length, 1);
    assert.deepStrictEqual((await state()).billable, [f.id]);
  });

  await t.test('Beispielfirma hat eine fällige 1. Mahnung', async () => {
    ok(await admin('POST', '/api/demo', { preset: 'lebensmittel' }));
    const s = ok(await admin('GET', '/api/state'));
    assert.ok(s.documents.some(d => d.dun_next === 2));
    assert.ok(s.documents.filter(d => d.status === 'bezahlt').every(d => d.paid === d.gross && d.payments.length === 1));
  });
});
