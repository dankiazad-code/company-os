'use strict';
// Mehrere Positionen, echte Chargen, geprüfte Annahme, Einlesen und Rückruf gegen eine echte PostgreSQL-Datenbank.
// Start:  TEST_DATABASE_URL=postgres://... npm test   (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const URL_ = process.env.TEST_DATABASE_URL;
test('Aufträge mit mehreren Positionen, Chargen und geprüfter Annahme', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  process.env.DATABASE_URL = URL_;
  const db = require('../src/db');
  const A = require('../src/auth');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  let srv;
  t.after(async () => { if (srv) srv.close(); await db.pool.end(); });
  const val = async (sql, args) => Object.values((await db.q(sql, args)).rows[0])[0];

  // ---------- Alte Daten: Stand 003 befüllen, dann 004 ----------
  const old = {};
  await t.test('Migration übernimmt alte Belege, Entnahmen und Bewegungen', async () => {
    await db.q('CREATE TABLE schema_version (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const f of ['001_schema.sql', '002_invoice_outbox.sql', '003_lager.sql']) {
      await db.q(fs.readFileSync(path.join(__dirname, '..', 'db', f), 'utf8'));
      await db.q('INSERT INTO schema_version(file) VALUES ($1)', [f]);
    }
    const ins = async (table, o) => (await db.q(`INSERT INTO ${table}(${Object.keys(o)}) VALUES (${Object.keys(o).map((_, i) => '$' + (i + 1))}) RETURNING *`, Object.values(o))).rows[0];
    old.admin = await ins('users', { email: 'admin@t.de', name: 'Admin', password_hash: A.hashPassword('Admin123456'), is_platform_admin: true, must_change_pw: false });
    old.co = await ins('companies', { name: 'Altbestand', setup_done: true });
    const company_id = old.co.id;
    const cu = await ins('customers', { company_id, no: 'K-1001', name: 'Altkunde' });
    const a = await ins('articles', { company_id, sku: 'ALT-1', name: 'Honig', per_unit: 6, base_unit: 'Gläser', track_batch: true });
    old.lager = await ins('locations', { company_id, code: 'A-01' });
    old.versand = await ins('locations', { company_id, code: 'V-01', kind: 'versand' });
    old.person = await ins('staff', { company_id, name: 'Alt' });
    for (const [n, batch, mhd] of [[1, 'H1', '2098-01-01'], [2, 'H2', '2099-01-01']]) {
      const po = await ins('purchase_orders', { company_id, no: `BE-${n}`, supplier: 'Imker', article_id: a.id, qty_units: 10, status: 'erhalten' });
      await ins('receipts', { company_id, no: `WE-${n}`, po_id: po.id, article_id: a.id, qty_units: 10, qty_base: 60, location_id: old.lager.id, batch, best_before: mhd });
      await ins('stock_moves', { company_id, article_id: a.id, to_loc: old.lager.id, qty_base: 60, kind: 'eingang', ref: `WE-${n}`, batch, best_before: mhd });
    }
    // Früher wurde immer die älteste Charge eingetragen: H1 ist mit 12 von 10 Kartons überzogen
    const order = async (n, units, status) => {
      const d = await ins('documents', { company_id, no: `AB-2025-00${n}`, type: 'Auftrag', customer_id: cu.id, service: 'ALT-1 · Honig', unit: 'Karton', qty: units, price: 10, amount: units * 10, vat: units * 1.9, gross: units * 11.9, status: 'in Arbeit', article_id: a.id });
      const p = await ins('picks', { company_id, no: `PL-${n}`, order_id: d.id, article_id: a.id, qty_units: units, qty_base: units * 6, from_loc: old.lager.id, to_loc: old.versand.id, batch: 'H1', best_before: '2098-01-01', status });
      if (status !== 'offen') await ins('stock_moves', { company_id, article_id: a.id, from_loc: old.lager.id, to_loc: old.versand.id, qty_base: units * 6, kind: 'entnahme', ref: p.no, batch: 'H1', best_before: '2098-01-01' });
      return { d, p };
    };
    old.sent = await order(1, 12, 'versendet');
    old.dn = await ins('delivery_notes', { company_id, no: 'LS-1', order_id: old.sent.d.id, pick_id: old.sent.p.id, qty_units: 12, qty_base: 72, packages: 12, handed_at: new Date(), delivered_at: new Date(), received_by: 'X' });
    await ins('stock_moves', { company_id, article_id: a.id, from_loc: old.versand.id, qty_base: 72, kind: 'ausgang', ref: 'LS-1', batch: 'H1', best_before: '2098-01-01' });
    old.open = await order(2, 5, 'offen');
    await ins('documents', { company_id, no: 'RE-2025-001', type: 'Rechnung', customer_id: cu.id, service: 'Beratung', qty: 1.5, price: 100, amount: 150, vat: 28.5, gross: 178.5, status: 'bezahlt' });

    old.half = await ins('documents', { company_id, no: 'AB-2025-009', type: 'Auftrag', customer_id: cu.id, service: 'ALT-1 · Honig', unit: 'Karton', qty: 1.5, price: 10, amount: 15, vat: 2.85, gross: 17.85, status: 'in Arbeit', article_id: a.id });

    await db.migrate();
    assert.strictEqual(await val('SELECT count(*)::int FROM document_lines'), 4, 'je Beleg eine Position');
    assert.strictEqual(await val('SELECT count(*)::int FROM documents d JOIN document_lines l ON l.document_id=d.id AND l.pos=1 AND l.amount=d.amount AND l.qty=d.qty AND l.vat_rate=d.vat_rate AND l.article_id IS NOT DISTINCT FROM d.article_id'), 4);
    assert.strictEqual(await val('SELECT count(*)::int FROM picks p JOIN pick_lines pl ON pl.pick_id=p.id AND pl.qty_units=p.qty_units AND pl.batch=p.batch AND pl.from_loc=p.from_loc'), 2);
    assert.strictEqual(await val('SELECT count(*)::int FROM stock_moves'), 4);
    await assert.rejects(ins('stock_moves', { company_id, article_id: a.id, from_loc: old.versand.id, qty_base: 72, kind: 'ausgang', ref: 'LS-1', line_no: 1 }), /stock_moves_once/, 'Doppelbuchung bleibt unmöglich');
    await db.migrate(); // zweiter Start ändert nichts
  });

  const { app } = require('../src/server');
  srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const ct = r.headers.get('content-type') || '';
      return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
    };
  };
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@t.de', password: 'Admin123456' });
  // Firma mit angemeldetem Inhaber
  const firm = async (name, email) => {
    const pw = (await admin('POST', '/api/admin/companies', { name, ownerName: 'Chef', ownerEmail: email })).body.tempPassword;
    const c = client();
    await c('POST', '/api/auth/login', { email, password: pw });
    await c('POST', '/api/me/password', { current: pw, next: 'NeuesPasswort1' });
    return c;
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const fails = (r, status, re) => { assert.strictEqual(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };

  await t.test('Alte Aufträge laufen weiter: falsche Charge neu verteilen, Rechnung wie bisher', async () => {
    ok(await admin('POST', '/api/session/company', { companyId: old.co.id }));
    // PL-2 nennt Charge H1, davon ist aber nichts mehr da
    fails(await admin('POST', `/api/lager/picks/${old.open.p.id}/confirm`, { staff_id: old.person.id, qty_units: 5 }), 409, /neu zuteilen/);
    const r = ok(await admin('POST', `/api/lager/orders/${old.open.d.id}/allocate`, {}));
    assert.strictEqual(r.pick.no, 'PL-2');
    assert.deepStrictEqual(r.pick.lines.map(l => [l.batch, l.qty_units]), [['H2', 5]]);
    ok(await admin('POST', `/api/lager/picks/${old.open.p.id}/confirm`, { staff_id: old.person.id, qty_units: 5 }));
    const L = ok(await admin('GET', '/api/lager'));
    assert.strictEqual(L.stockBatches.filter(b => b.location_id === old.lager.id).reduce((n, b) => n + b.qty_base, 0), 18, '20 − 12 − 5 = 3 Kartons');
    assert.match(ok(await admin('GET', '/api/lager/batches/H1')).warning, /andere/, 'unsichere alte Zuordnung wird gemeldet');
    ok(await admin('POST', `/api/documents/${old.sent.d.id}/action`, { action: 'finish' }));
    const re = ok(await admin('GET', '/api/state')).documents.find(d => d.from_no === 'AB-2025-001');
    assert.deepStrictEqual([re.amount, re.vat, re.lines.length], [120, 22.8, 1]);
    ok(await admin('POST', `/api/documents/${old.half.id}/action`, { action: 'finish' })); // krumme Menge läuft als Leistung weiter
  });

  // ---------- Neue Firma ----------
  const o = await firm('Großhandel', 'gh@t.de');
  const post = async (url, body) => ok(await o('POST', url, body));
  const loc = {}, art = {};
  for (const [code, kind] of [['A-01', 'lager'], ['A-02', 'lager'], ['V-01', 'versand']]) loc[code] = (await post('/api/lager/locations', { code, kind })).id;
  const who = (await post('/api/lager/staff', { name: 'Mira' })).id;
  for (const [sku, name, price, vat_rate] of [['OL', 'Oliven', 10, 7], ['AJ', 'Ajvar', 20, 7], ['BU', 'Bulgur', 5.55, 7], ['KO', 'Korb', 8, undefined], ['X1', 'Ohne Preis', 0, 7]])
    art[sku] = (await post('/api/lager/articles', { sku, name, price, vat_rate, per_unit: 12, base_unit: 'Gläser', track_batch: true })).id;
  const cust = async name => (await post('/api/customers', { name, email: 'k@k.de' })).id;
  const k1 = await cust('Laden Eins'), k2 = await cust('Laden Zwei');
  const stock = async (sku, place, qty, batch, best_before) => {
    const po = await post('/api/lager/purchase-orders', { article_id: art[sku], supplier: `Lieferant ${sku}`, qty_units: qty });
    return post(`/api/lager/purchase-orders/${po.id}/receive`, { location_id: loc[place], staff_id: who, qty_units: qty, batch, best_before });
  };
  const order = async (lines, extra = {}) => (await post('/api/orders', { customerId: k1, lines: lines.map(([sku, qty, price]) => ({ article_id: art[sku], qty, price })), ...extra })).id;
  const alloc = (id, from) => o('POST', `/api/lager/orders/${id}/allocate`, { to_loc: loc['V-01'], from_loc: from ? loc[from] : undefined });
  const parts = pick => pick.lines.map(l => [l.sku, l.from_code, l.batch, l.qty_units]);
  const ship = async pick => { // packen, Lieferschein, Übergabe
    ok(await o('POST', `/api/lager/picks/${pick.id}/confirm`, { staff_id: who, qty_units: pick.qty_units }));
    const dn = (await post(`/api/lager/picks/${pick.id}/delivery-note`, { staff_id: who })).dn;
    await post(`/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: who, driver: 'Sami', tour: 'T1', packages: pick.qty_units });
    return dn;
  };
  const finish = id => o('POST', `/api/documents/${id}/action`, { action: 'finish' });
  const docs = async () => ok(await o('GET', '/api/state')).documents;
  const invoiceOf = async id => { const all = await docs(); return all.find(d => d.type === 'Rechnung' && d.from_no === all.find(x => x.id === id).no); };
  const left = async sku => ok(await o('GET', '/api/lager')).stockBatches.filter(b => b.article_id === art[sku] && b.location_id !== loc['V-01']).map(b => [b.batch, b.qty_base / 12]);

  await t.test('Chargenwechsel auf demselben Platz und Aufteilung über zwei Chargen', async () => {
    await stock('OL', 'A-01', 10, 'D01', '2098-01-31');
    await stock('OL', 'A-01', 10, 'D02', '2099-01-31');
    const p1 = ok(await alloc(await order([['OL', 10]]), 'A-01')).pick;
    assert.deepStrictEqual(parts(p1), [['OL', 'A-01', 'D01', 10]]);
    await ship(p1);
    const id2 = await order([['OL', 3]]);
    const p2 = ok(await alloc(id2)).pick;
    assert.deepStrictEqual(parts(p2), [['OL', 'A-01', 'D02', 3]], 'D01 ist leer, also D02');
    const dn2 = await ship(p2);
    assert.deepStrictEqual(await left('OL'), [['D02', 7]]);
    assert.match((await o('GET', `/lager/ls/${dn2.id}`)).body, /D02/);
    assert.strictEqual(await val(`SELECT batch FROM stock_moves WHERE kind='ausgang' AND ref=$1`, [dn2.no]), 'D02');

    // zwei Chargen, zweiter Platz
    await stock('AJ', 'A-02', 3, 'A1', '2098-01-31');
    await stock('AJ', 'A-01', 4, 'A2', '2098-06-30');
    const id = await order([['AJ', 5], ['OL', 2], ['AJ', 1]]);
    const r = ok(await alloc(id));
    assert.deepStrictEqual(parts(r.pick), [['AJ', 'A-02', 'A1', 3], ['AJ', 'A-01', 'A2', 2], ['OL', 'A-01', 'D02', 2], ['AJ', 'A-01', 'A2', 1]]);
    assert.strictEqual(r.pick.qty_units, 8);
    assert.ok(ok(await alloc(id)).repeated, 'zweite Zuteilung ändert nichts');
    const dn = await ship(r.pick);
    assert.ok(ok(await o('POST', `/api/lager/picks/${r.pick.id}/confirm`, { staff_id: who, qty_units: 8 })).repeated);
    assert.strictEqual(await val(`SELECT count(*)::int FROM stock_moves WHERE ref=$1`, [dn.no]), 4, 'eine Bewegung je Zeile');
    assert.deepStrictEqual(await left('AJ'), [['A2', 1]]);
    assert.deepStrictEqual((await docs()).find(d => d.id === id).lines.map(l => l.pos), [1, 2, 3]);
  });

  await t.test('Zu wenig Ware oder abgelaufen: Fehlmenge genannt, nichts reserviert', async () => {
    await stock('BU', 'A-01', 5, 'ALT', '2020-01-01');
    await stock('BU', 'A-01', 2, 'NEU', '2098-01-01');
    const id = await order([['OL', 1], ['BU', 4]]);
    const r = await alloc(id);
    fails(r, 409, /BU Bulgur: es fehlen 2 Kartons = 24 Gläser \(abgelaufene Ware/);
    assert.strictEqual(await val('SELECT count(*)::int FROM picks WHERE order_id=$1', [id]), 0);
    assert.strictEqual(ok(await o('GET', '/api/lager')).reserved.length, 0);
    fails(await alloc(await order([['AJ', 1]]), 'A-02'), 409, /auf A-02/);
    const ok2 = ok(await alloc(await order([['BU', 2]]))).pick;
    assert.deepStrictEqual(parts(ok2), [['BU', 'A-01', 'NEU', 2]]);
    // Ware läuft nach der Zuteilung ab: Entnahme wird abgelehnt
    await db.q(`UPDATE stock_moves SET best_before='2021-01-01' WHERE batch='NEU'`);
    await db.q(`UPDATE pick_lines SET best_before='2021-01-01' WHERE batch='NEU'`);
    fails(await o('POST', `/api/lager/picks/${ok2.id}/confirm`, { staff_id: who, qty_units: 2 }), 409, /abgelaufen/);
    fails(await alloc(ok2.order_id), 409, /es fehlen/);
    assert.strictEqual(await val('SELECT count(*)::int FROM pick_lines WHERE pick_id=$1', [ok2.id]), 1, 'misslungene Neuverteilung lässt alles stehen');
  });

  await t.test('Gleichzeitige Zuteilung vergibt denselben Bestand nur einmal', async () => {
    await stock('KO', 'A-01', 10, 'K1', '2098-01-01');
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await order(i % 2 ? [['KO', 4], ['OL', 1]] : [['OL', 1], ['KO', 4]]));
    const rs = await Promise.all(ids.map(id => alloc(id)));
    assert.deepStrictEqual(rs.map(r => r.status).sort(), [200, 200, 409, 409, 409, 409]);
    const again = await Promise.all([1, 2, 3].map(() => alloc(ids[rs.findIndex(r => r.status === 200)])));
    assert.ok(again.every(r => r.body.repeated));
    assert.strictEqual(await val('SELECT SUM(qty_units)::int FROM pick_lines WHERE article_id=$1', [art.KO]), 8);
  });

  let recall;
  await t.test('Bruch und Fehlmenge: Rechnung gesperrt bis geklärt, dann nur angenommene Menge', async () => {
    await stock('AJ', 'A-01', 20, 'R1', '2099-12-31');
    await stock('KO', 'A-01', 20, 'K2', '2099-12-31');
    const id = await order([['AJ', 6, 19.99], ['KO', 3]], { ref: 'PO-77' });
    fails(await finish(id), 409, /Zustellung bestätigt/);
    const pick = ok(await alloc(id)).pick;
    const dn = await ship(pick);
    fails(await finish(id), 409, /Zustellung bestätigt/);
    const url = `/api/lager/delivery-notes/${dn.id}`;
    const aj = pick.lines.filter(l => l.sku === 'AJ');
    assert.deepStrictEqual(aj.map(l => [l.batch, l.qty_units]), [['A2', 1], ['R1', 5]]);
    const send = lines => o('POST', `${url}/delivered`, { received_by: 'Kunde', lines, note: 'nass' });
    fails(await send([{ pick_line_id: aj[1].id, damaged: 4, missing: 2 }]), 400, /mehr als geliefert/);
    fails(await send([{ pick_line_id: aj[1].id, damaged: 0.5 }]), 400, /ganze Zahl/);
    fails(await send([{ pick_line_id: aj[1].id, damaged: -1 }]), 400, /ganze Zahl/);
    fails(await send([{ pick_line_id: id, damaged: 1 }]), 400, /gehört nicht/);
    assert.strictEqual(await val('SELECT SUM(damaged_units)::int FROM pick_lines WHERE pick_id=$1', [pick.id]), 0, 'Fehler ändert nichts');
    assert.strictEqual(ok(await send([{ pick_line_id: aj[1].id, damaged: 1, missing: 1 }])).deviation, 'offen');
    assert.ok(ok(await send([])).repeated);
    fails(await finish(id), 409, /Abweichung offen/);
    assert.ok(!(await o('GET', '/api/lager/delivery-notes.csv')).body.includes(dn.no), 'ungeklärt wird nicht exportiert');
    fails(await o('POST', `${url}/clear`, {}), 400, /notieren/);
    ok(await o('POST', `${url}/clear`, { note: 'Gutschrift vereinbart' }));
    assert.ok(ok(await o('POST', `${url}/clear`, { note: 'x' })).repeated);
    const row = ok(await o('GET', '/api/lager')).deliveryNotes.find(x => x.id === dn.id);
    assert.deepStrictEqual([row.deviation, row.cleared_by_name, row.deviation_note], ['geklaert', 'Chef', 'nass\nGeklärt: Gutschrift vereinbart']);

    ok(await finish(id));
    const re = await invoiceOf(id);
    assert.deepStrictEqual(re.lines.map(l => [l.qty, l.price, l.amount, l.vat_rate]), [[4, 19.99, 79.96, 7], [3, 8, 24, 19]]);
    assert.deepStrictEqual([re.amount, re.vat, re.gross, re.customer_ref], [103.96, 10.16, 114.12, 'PO-77'], '7 % auf Lebensmittel, 19 % auf den Korb');
    assert.match((await o('GET', `/doc/${re.id}`)).body, /AJ · Ajvar/);
    const csv = (await o('GET', '/api/export/invoices.csv')).body.split('\r\n').filter(l => l.startsWith(re.no));
    assert.strictEqual(csv.length, 2, 'je Steuersatz eine Zeile');
    assert.strictEqual((await finish(id)).status, 409, 'keine zweite Rechnung');
    const checked = (await o('GET', '/api/lager/delivery-notes.csv')).body;
    assert.match(checked, /Lieferschein;Auftrag;Bestellnummer;Kunde;Artikel;geliefert;angenommen;Bruch;fehlt;Charge;MHD/);
    assert.match(checked, new RegExp(`${dn.no};[^;]+;PO-77;Laden Eins;AJ;5;3;1;1;R1;31\\.12\\.2099`));
    recall = dn;
  });

  await t.test('Lebensmittel mit 7 %, Position mit 0 entfällt, alles abgelehnt ergibt keine Rechnung', async () => {
    const run = async rejected => {
      const id = await order([['AJ', 2], ['OL', 1]]);
      const pick = ok(await alloc(id)).pick, dn = await ship(pick);
      ok(await o('POST', `/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: 'K', lines: pick.lines.filter(l => rejected.includes(l.sku)).map(l => ({ pick_line_id: l.id, damaged: l.qty_units })) }));
      ok(await o('POST', `/api/lager/delivery-notes/${dn.id}/clear`, { note: 'ok' }));
      return { id, msg: ok(await finish(id)).message };
    };
    const part = await run(['OL']);
    const re = await invoiceOf(part.id);
    assert.deepStrictEqual([re.lines.length, re.amount, re.vat, re.vat_rate, re.service], [1, 40, 2.8, 7, 'AJ · Ajvar']);
    const none = await run(['OL', 'AJ']);
    assert.match(none.msg, /keine Rechnung/);
    assert.strictEqual(await invoiceOf(none.id), undefined);
    assert.strictEqual((await docs()).find(d => d.id === none.id).status, 'erledigt');
  });

  await t.test('Auftrag direkt anlegen: Preise, Prüfungen, Bestellnummer nur einmal', async () => {
    const mk = body => o('POST', '/api/orders', { customerId: k1, ...body });
    const r = ok(await mk({ ref: 'B-1', ship_hint: 'Hof', lines: [{ article_id: art.BU, qty: 2 }, { service: 'Fracht', unit: 'Pauschal', qty: 1, price: 12.5 }] }));
    const d = (await docs()).find(x => x.id === r.id);
    assert.deepStrictEqual([d.status, d.customer_ref, d.ship_hint, d.service, d.qty, d.amount, d.vat, d.article_id], ['in Arbeit', 'B-1', 'Hof', 'BU · Bulgur und 1 weitere', 1, 23.6, 3.16, art.BU]);
    assert.strictEqual(ok(await mk({ ref: 'b-1', lines: [{ article_id: art.BU, qty: 9 }] })).id, r.id, 'gleiche Bestellnummer, kein zweiter Auftrag');
    const n = await val('SELECT count(*)::int FROM documents');
    const twice = await Promise.all([1, 2, 3, 4].map(() => mk({ ref: 'B-2', lines: [{ article_id: art.OL, qty: 1 }] })));
    assert.strictEqual(new Set(twice.map(x => ok(x).id)).size, 1);
    assert.strictEqual(await val('SELECT count(*)::int FROM documents'), n + 1);
    fails(await mk({ lines: [] }), 400, /mindestens eine/);
    fails(await mk({ lines: [{ article_id: art.OL, qty: 0 }] }), 400, /größer als 0/);
    fails(await mk({ lines: [{ article_id: art.OL, qty: 1.5 }] }), 400, /ganzen Einheiten/);
    fails(await mk({ lines: [{ article_id: art.X1, qty: 1 }] }), 400, /kein Preis/);
    // reine Dienstleistung wird ohne Lieferung abgerechnet
    const s = ok(await mk({ lines: [{ service: 'Beratung', qty: 1.5, price: 100 }] }));
    ok(await finish(s.id));
    assert.strictEqual((await invoiceOf(s.id)).gross, 178.5);
  });

  await t.test('Artikel nachträglich zuordnen übernimmt dessen Steuersatz', async () => {
    const { id } = ok(await o('POST', '/api/orders', { customerId: k1, lines: [{ service: 'Olivenkiste', qty: 1, price: 100 }] }));
    ok(await o('POST', `/api/lager/articles/${art.OL}`, { vat_rate: '7' }));
    ok(await o('POST', `/api/lager/orders/${id}`, { article_id: art.OL }));
    const d = (await docs()).find(x => x.id === id);
    assert.deepStrictEqual([d.article_id, d.lines[0].article_id, d.lines[0].vat_rate, d.gross], [art.OL, art.OL, 7, 107]);
    fails(await finish(id), 409, /Lagerware/);
    const multi = await order([['OL', 1], ['AJ', 1]]);
    fails(await o('POST', `/api/lager/orders/${multi}`, { article_id: art.BU }), 400, /Position auswählen/);
  });

  await t.test('Einlesen: Probelauf, Doppelung, Fehlerzeile, Dezimalkomma', async () => {
    const no = await val(`SELECT no FROM customers WHERE id=$1`, [k2]);
    const csv = ['\ufeffBestellnummer;Kunde;ARTIKEL;Menge;Preis', `W-1;${no};ol;2;9,95`, 'W-1;Laden Zwei;AJ;1;', 'W-2;"Laden Eins";BU;3;1.234,50', 'W-3;Laden Eins;GIBTSNICHT;1;1', 'W-3;Laden Eins;OL;zwei;1', 'W-4;Unbekannt;OL;1;1', 'B-1;Laden Eins;OL;1;1', 'W-5;Laden Eins;X1;1;', 'W-6;Laden Eins;OL;1.000;1', ''].join('\r\n');
    const imp = (body, c = o) => c('POST', '/api/orders/import', body);
    const count = () => val('SELECT count(*)::int FROM documents');
    const before = await count(), nos = await val('SELECT SUM(value)::int FROM counters');
    const dry = ok(await imp({ csv, dryRun: true }));
    assert.deepStrictEqual(dry.orders.map(x => [x.ref, x.lines, x.action]), [['W-1', 2, 'neu'], ['W-2', 1, 'neu'], ['W-3', 2, 'fehler'], ['W-4', 1, 'fehler'], ['B-1', 1, 'schon da'], ['W-5', 1, 'fehler'], ['W-6', 1, 'fehler']]);
    assert.match(dry.orders[2].errors.join(' '), /Zeile 5: Artikel „GIBTSNICHT“ gibt es nicht\. Zeile 6: Menge „zwei“/);
    assert.match(dry.orders[6].errors[0], /nicht eindeutig/);
    assert.strictEqual(dry.created, 0);
    assert.deepStrictEqual([await count(), await val('SELECT SUM(value)::int FROM counters')], [before, nos], 'Probelauf schreibt nichts, auch keine Nummern');

    const [r1, r2] = await Promise.all([imp({ csv }), imp({ csv })]);
    assert.strictEqual(ok(r1).created + ok(r2).created, 2, 'gleichzeitiges Einlesen legt nichts doppelt an');
    assert.strictEqual(await count(), before + 2);
    assert.strictEqual(ok(await imp({ csv })).created, 0);
    const all = await docs(), w1 = all.find(d => d.customer_ref === 'W-1'), w2 = all.find(d => d.customer_ref === 'W-2');
    assert.deepStrictEqual(w1.lines.map(l => [l.qty, l.price]), [[2, 9.95], [1, 20]]);
    assert.strictEqual(w1.customer_id, k2);
    assert.strictEqual(w2.amount, 3703.5);

    assert.strictEqual(ok(await imp({ csv: `bestellnummer,kunde,artikel,menge,preis\nK-1,${no},OL,1,"3,50"`, dryRun: true })).orders[0].action, 'neu');
    assert.strictEqual(ok(await imp({ csv: `bestellnummer\tkunde\tartikel\tmenge\nT-1\t${no}\tOL\t1`, dryRun: true })).orders[0].action, 'neu');
    fails(await imp({ csv: 'kunde;artikel\nx;y' }), 400, /fehlt: bestellnummer, menge/);
    fails(await imp({ csv: '' }), 400, /leer/);
    const big = n => 'bestellnummer;kunde;artikel;menge\n' + Array.from({ length: n }, (_, i) => `G-${i};${no};OL;1`).join('\n');
    fails(await imp({ csv: big(2001), dryRun: true }), 400, /Höchstens 2\.000 Zeilen/);
    assert.strictEqual(ok(await imp({ csv: big(2000), dryRun: true })).orders.length, 2000);
  });

  await t.test('Rückruf zeigt Herkunft, Empfänger und Restbestand', async () => {
    const r = ok(await o('GET', '/api/lager/batches/r1'));
    assert.strictEqual(r.batch, 'R1');
    assert.deepStrictEqual(r.received.map(x => [x.supplier, x.qty]), [['Lieferant AJ', 20]]);
    const s = r.shipped.find(x => x.dn_no === recall.no);
    assert.deepStrictEqual([s.customer, s.units, s.accepted, s.damaged, s.missing], ['Laden Eins', 5, 3, 1, 1]);
    assert.strictEqual(r.shipped.reduce((n, x) => n + x.units, 0) + r.on_hand.reduce((n, x) => n + x.units, 0), 20, 'jede Einheit ist nachgewiesen');
    assert.strictEqual(r.warning, '');
    assert.strictEqual((await o('GET', '/api/lager/batches/GIBTSNICHT')).status, 404);
    // Formel-Injektion: Kundenname und Lieferant dürfen in Excel nichts ausführen
    await db.q(`UPDATE customers SET name='=HYPERLINK("http://x")' WHERE id=$1`, [k1]);
    for (const url of ['/api/lager/batches/R1.csv', '/api/lager/batches/R1?format=csv', '/api/lager/delivery-notes.csv']) {
      const csv = (await o('GET', url)).body;
      assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)"/);
      assert.doesNotMatch(csv, /(^|;)"?=/m);
    }
    await db.q(`UPDATE customers SET name='Laden Eins' WHERE id=$1`, [k1]);
  });

  await t.test('Druckseite der Rückrufliste', { skip: !require('../src/render').chargePage && 'chargePage fehlt noch' }, async () => {
    const page = await o('GET', '/lager/charge/R1');
    assert.strictEqual(page.status, 200);
    assert.match(page.body, /R1/); assert.match(page.body, /Laden Eins/); assert.match(page.body, /Lieferant AJ/);
    assert.strictEqual((await o('GET', '/lager/charge/GIBTSNICHT')).status, 404);
  });

  await t.test('Mandantentrennung', async () => {
    const x = await firm('Fremd', 'x@t.de');
    const own = ok(await x('POST', '/api/customers', { name: 'Fremdkunde' })).id;
    assert.strictEqual((await x('GET', '/api/lager/batches/R1')).status, 404);
    assert.strictEqual((await x('GET', '/lager/charge/R1')).status, 404);
    assert.strictEqual((await x('GET', '/api/lager/delivery-notes.csv')).body.split('\r\n').length, 1);
    assert.strictEqual((await x('POST', `/api/lager/delivery-notes/${recall.id}/clear`, { note: 'x' })).status, 404);
    assert.strictEqual((await x('POST', `/api/lager/articles/${art.OL}`, { vat_rate: 19 })).status, 404);
    assert.strictEqual((await x('POST', '/api/orders', { customerId: k1, lines: [{ service: 'x', qty: 1, price: 1 }] })).status, 404);
    assert.strictEqual((await x('POST', '/api/orders', { customerId: own, lines: [{ article_id: art.OL, qty: 1, price: 1 }] })).status, 404);
    const r = ok(await x('POST', '/api/orders/import', { csv: 'bestellnummer;kunde;artikel;menge;preis\nA;Laden Eins;OL;1;1\nB;Fremdkunde;OL;1;1' }));
    assert.deepStrictEqual(r.orders.map(y => y.action), ['fehler', 'fehler']);
    const L = ok(await x('GET', '/api/lager'));
    assert.strictEqual(L.pickLines.length + L.stockBatches.length, 0);
    assert.strictEqual(ok(await x('GET', '/api/state')).documents.length, 0);
    assert.strictEqual((await client()('GET', '/api/lager/batches/R1')).status, 401);
  });

  await t.test('Musterlauf mit zweitem Auftrag zeigt zwei Chargen', async () => {
    const m = ok(await admin('POST', '/api/admin/musterlauf', { zweiter: true }));
    ok(await admin('POST', '/api/session/company', { companyId: m.companyId }));
    const st = ok(await admin('GET', '/api/state')), second = st.documents.find(d => d.no === m.secondOrderNo);
    assert.strictEqual(second.lines.length, 3);
    assert.strictEqual(second.vat_rate, 7);
    const L = ok(await admin('GET', '/api/lager'));
    const r = ok(await admin('POST', `/api/lager/orders/${second.id}/allocate`, { to_loc: L.locations.find(l => l.kind === 'versand').id }));
    assert.deepStrictEqual(r.pick.lines.map(l => [l.sku, l.batch, l.qty_units]), [['DEMO-OL-01', 'OL-D02', 2], ['DEMO-AJ-01', 'AJ-D01', 3], ['DEMO-AJ-01', 'AJ-D02', 2], ['DEMO-BU-01', 'BU-D01', 3]]);
    ok(await admin('POST', '/api/admin/musterlauf', { zweiter: true })); // Ersetzen räumt auch Positionen und Zeilen weg
  });
  // ---------- Befunde aus der Gegenprüfung ----------
  await t.test('Rundung kaufmännisch, auch bei halben Cent', async () => {
    const { vatOf, mul, r2 } = require('../src/ops');
    assert.deepStrictEqual([vatOf(14.5, 7), vatOf(64.5, 7), vatOf(1.5, 19), mul(1.5, 20.33), r2(1.005), vatOf(-14.5, 7)], [1.02, 4.52, 0.29, 30.5, 1.01, -1.02]);
    for (let c = 1; c <= 200000; c += 7) for (const p of [7, 19]) {
      const exact = Number((BigInt(c) * BigInt(p) * 2n + 100n) / 200n) / 100;
      assert.strictEqual(vatOf(c / 100, p), exact, `${c} Cent, ${p} %`);
    }
  });
  await t.test('Gepackte Ware bleibt beim Auftrag, nur Lagerplatz und Versandplatz sind erlaubt', async () => {
    art.KP = (await post('/api/lager/articles', { sku: 'KP', name: 'Kapern', price: 4, vat_rate: 7, per_unit: 12, base_unit: 'Gläser', track_batch: true })).id;
    await stock('KP', 'A-01', 5, 'KP-1', '2097-01-01');
    const a = await order([['KP', 5]]), b = await order([['KP', 2]]);
    fails(await o('POST', `/api/lager/orders/${a}/allocate`, { to_loc: loc['A-02'] }), 400, /kein Bereitstellplatz/);
    const p = ok(await alloc(a)).pick;
    await post(`/api/lager/picks/${p.id}/confirm`, { staff_id: who, qty_units: 5 });
    fails(await alloc(b, 'V-01'), 400, /kein Lagerplatz/);
    fails(await alloc(b), 409, /Nicht genug/);
  });
  await t.test('Leistungsdatum, Storno mit eigenem Beleg, Auftrag neu berechnen', async () => {
    await stock('KO', 'A-02', 3, 'KO-R', '2097-02-01');
    const id = await order([['KO', 3, 14.5]]), p = ok(await alloc(id)).pick;
    await post(`/api/lager/picks/${p.id}/confirm`, { staff_id: who, qty_units: 3 });
    const dn = (await post(`/api/lager/picks/${p.id}/delivery-note`, { staff_id: who })).dn;
    await post(`/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: who, driver: 'F', tour: '1', packages: 3 });
    await post(`/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: 'Frau Privat' });
    await db.q("UPDATE delivery_notes SET delivered_at=now()-interval '5 days' WHERE id=$1", [dn.id]);
    await post(`/api/lager/articles/${art.KO}`, { vat_rate: 7 }); // Satz ändert sich nach der Bestätigung
    await post(`/api/documents/${id}/action`, { action: 'finish' });
    const docs = async () => ok(await o('GET', '/api/state')).documents;
    const ab = (await docs()).find(d => d.id === id), re = (await docs()).find(d => d.type === 'Rechnung' && d.from_no === ab.no);
    assert.strictEqual(re.vat_rate, ab.vat_rate, 'Rechnung behält den bestätigten Steuersatz');
    const day = new Date(Date.now() - 5 * 864e5).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' });
    assert.ok(ok(await o('GET', `/doc/${re.id}`)).includes(`<td>Leistungsdatum</td><td>${day}</td>`));
    await post(`/api/documents/${re.id}/action`, { action: 'cancel' });
    const st = (await docs()).find(d => d.type === 'Storno' && d.from_no === re.no);
    assert.deepStrictEqual([st.amount, st.vat, st.gross, st.lines.length], [-re.amount, -re.vat, -re.gross, 1]);
    assert.match(ok(await o('GET', `/doc/${st.id}`)), /Storno zu Rechnung/);
    await post(`/api/documents/${id}/action`, { action: 'finish' });
    assert.strictEqual((await docs()).filter(d => d.type === 'Rechnung' && d.from_no === ab.no && d.status === 'offen').length, 1);
    fails(await o('POST', `/api/documents/${id}/action`, { action: 'finish' }), 409, /passt nicht/);
    // Art. 15 und 17 DSGVO umfassen auch die Lieferung
    assert.match(JSON.stringify(ok(await o('GET', `/api/customers/${k1}/export`)).lieferungen), /Frau Privat/);
    const later = ok(await o('POST', `/api/customers/${k1}/erase`, {}));
    assert.strictEqual(later.mode, 'restricted');
    assert.ok(!JSON.stringify(ok(await o('GET', '/api/lager')).deliveryNotes).includes('Frau Privat'));
    assert.strictEqual(await val("SELECT count(*)::int FROM activity_log WHERE text LIKE '%Frau Privat%'"), 0);
    assert.strictEqual(await val("SELECT count(*)::int FROM audit_log WHERE action LIKE '%Frau Privat%'"), 0);
  });
  await t.test('Krumme Mengen, Artikel lösen, Storno eines Auftrags, doppeltes Senden, gleichzeitige Vorgänge', async () => {
    fails(await o('POST', '/api/documents', { customerId: k2, service: 'KO · Korb', qty: 1.5, price: 8 }), 400, /ganzen Einheiten/);
    const id = (await post('/api/orders', { customerId: k2, ref: 'S-1', lines: [{ article_id: art.OL, qty: 1 }] })).id;
    fails(await o('POST', `/api/lager/orders/${id}`, { article_id: null }), 409, /bleibt Lagerware/);
    await post(`/api/documents/${id}/action`, { action: 'cancel' });
    fails(await alloc(id), 400, /storniert/);
    assert.notStrictEqual((await post('/api/orders', { customerId: k2, ref: 'S-1', lines: [{ article_id: art.OL, qty: 1 }] })).id, id, 'Bestellnummer ist nach Storno wieder frei');
    const twice = { customerId: k2, request_key: 'abc', lines: [{ article_id: art.OL, qty: 1 }] };
    const [x, y] = await Promise.all([post('/api/orders', twice), post('/api/orders', twice)]);
    assert.strictEqual(x.id, y.id);
    fails(await o('POST', '/api/orders', { ...twice, request_key: '', ref: 'R'.repeat(81) }), 400, /zu lang/);
    const offers = [];
    for (let i = 0; i < 15; i++) { const d = await post('/api/documents', { customerId: k2, service: 'Beratung', qty: 1, price: 5 }); await post(`/api/documents/${d.id}/action`, { action: 'release' }); offers.push(d.id); }
    const all = await Promise.all(offers.flatMap(d => [o('POST', `/api/documents/${d}/action`, { action: 'accept' }), o('POST', '/api/orders', { customerId: k2, lines: [{ service: 'Beratung', qty: 1, price: 5 }] })]));
    assert.deepStrictEqual([...new Set(all.map(r => r.status))], [200]);
  });
  await t.test('Unmögliche Eingaben bekommen eine verständliche Meldung', async () => {
    fails(await o('POST', '/api/lager/articles', { sku: 'Z', name: 'Z', per_unit: 3e9 }), 400, /höchstens/);
    const po = await post('/api/lager/purchase-orders', { article_id: art.OL, supplier: 'X', qty_units: 1 });
    fails(await o('POST', `/api/lager/purchase-orders/${po.id}/receive`, { location_id: loc['A-01'], staff_id: who, qty_units: 1, batch: 'Q', best_before: '2027-02-30' }), 400, /Datum/);
    fails(await o('POST', '/api/orders/import', { csv: 'bestellnummer;kunde;artikel;menge\nn\u00001;K-1001;OL;1' }), 400, /unlesbare/);
    fails(await o('POST', '/api/orders/import', { csv: 'x'.repeat(3e6) }), 413, /zu groß/);
    fails(await o('GET', '/api/lager/batches/%00'), 400, /unzulässige/);
  });
});
