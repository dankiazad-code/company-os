'use strict';
// Tourenplanung: Rechenkern und kompletter Ablauf gegen eine echte PostgreSQL-Datenbank (die Datenbank wird dabei geleert!)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const URL_ = process.env.TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const geo = require('../src/geo');
const P = require('../src/touren-plan');

const zip = (z, city = '') => geo.locate({ zip: z, city });
const halt = (id, z, o = {}) => ({ id, at: zip(z), packages: 5, unload: 15, from: null, to: null, ...o });

test('Entfernungen: plausibel, ohne Netz, unklare Orte werden nicht geraten', () => {
  const k = zip('50829'), b = zip('53111');
  assert.ok(geo.leg(k, b).km > 25 && geo.leg(k, b).km < 45, 'Köln bis Bonn');
  assert.ok(geo.leg(k, zip('10115')).km > 540 && geo.leg(k, zip('10115')).km < 680, 'Köln bis Berlin');
  assert.ok(zip('', 'Frankfurt').problem, 'zwei Städte heißen so');
  assert.ok(zip('', '').problem);
  assert.ok(geo.leg(k, null).min > 0, 'unbekannter Punkt bekommt einen Schätzwert');
});

test('Rechenkern: Platz, Annahmezeiten, Lenkzeit, Reihenfolge', () => {
  const depot = zip('50829'), z = ['53111', '50667', '51465', '40212', '41061', '51373', '53173', '50321'];
  const halte = z.map((x, i) => halt('h' + i, x, { packages: 10 }));
  const r = P.plan({ depot, halte, wagen: [{ id: 'a', cap: 40 }, { id: 'b', cap: 40 }], start: 420, end: 1080 });
  assert.deepStrictEqual(r.open, []);
  assert.deepStrictEqual(r.tours.flatMap(t => t.route.map(s => s.id)).sort(), halte.map(h => h.id).sort(), 'jeder Halt genau einmal');
  for (const t of r.tours) { assert.ok(t.load <= 40); assert.ok(t.back <= 1080); }
  const kurz = P.plan({ depot, halte: [halt('früh', '53111', { to: 540 }), halt('spät', '50321', { from: 600 })], wagen: [{ id: 'a', cap: null }], start: 420, end: 1080 });
  const [e, l] = [kurz.tours[0].stops.find(s => s.id === 'früh'), kurz.tours[0].stops.find(s => s.id === 'spät')];
  assert.ok(e.arrive <= 540); assert.ok(l.begin >= 600, 'wartet, bis der Kunde annimmt');
  const nein = P.plan({ depot, halte: [halt('voll', '53111', { packages: 50 }), halt('weit', '10115')], wagen: [{ id: 'a', cap: 40 }], start: 420, end: 1080 });
  assert.strictEqual(nein.tours.length, 0);
  assert.ok(nein.open.length === 2 && nein.open.every(o => o.reason), 'was nicht passt, bekommt einen Grund');
  const lang = P.run([halt('x', '33602')], { cap: null }, { depot, start: 360, end: 1200 });
  assert.strictEqual(lang.pause, 45, 'lange Fahrt bekommt 45 Minuten Pause');
  const s1 = JSON.stringify(P.plan({ depot, halte, wagen: [{ id: 'a', cap: 90 }], start: 420, end: 1080 }).tours[0].route.map(s => s.id));
  assert.strictEqual(s1, JSON.stringify(P.plan({ depot, halte, wagen: [{ id: 'a', cap: 90 }], start: 420, end: 1080 }).tours[0].route.map(s => s.id)), 'gleiche Eingabe, gleiches Ergebnis');
});

test('Ablauf: planen, ändern, freigeben, losfahren, zustellen, nicht zugestellt', { skip: !URL_ && 'TEST_DATABASE_URL nicht gesetzt' }, async t => {
  const db = require('../src/db');
  await db.q('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  const T = require('../src/touren'), { firma, KUNDEN } = require('./hilfe/touren'), { app } = require('../src/server');
  const srv = app.listen(0), B = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => { srv.close(); await db.pool.end(); });
  const F = await firma(db), heute = T.today(), push = require('../src/push'), gesendet = [], notify = push.notify;
  push.notify = (c, id, m) => { gesendet.push(m); return notify(c, id, m); };
  t.after(() => { push.notify = notify; });
  const client = async email => {
    let cookie = '';
    const f = async (method, path, body) => {
      const r = await fetch(B + path, { method, headers: { 'X-COS': '1', 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      return { status: r.status, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
    };
    await f('POST', '/api/auth/login', { email, password: F.pw });
    f.home = (await f('GET', '/api/app/home')).body;
    f.do = (type, body, { key = crypto.randomUUID(), at = new Date() } = {}) => f('POST', '/api/app/do', { key, type, body, at: at.toISOString(), company_id: F.co.id, user_id: f.home.user.id });
    return f;
  };
  const ok = r => { assert.strictEqual(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const no = (r, status, re) => { assert.strictEqual(r.status, status, JSON.stringify(r.body)); if (re) assert.match(r.body.error, re); };
  const chef = await client('chef@touren.demo'), sami = await client('sami@touren.demo'), lena = await client('lena@touren.demo');
  const day = async (d = heute) => ok(await chef('GET', '/api/touren?day=' + d));

  const cu = [], ord = [];
  for (const k of KUNDEN.slice(0, 6)) cu.push(await F.kunde(k));
  for (const c of cu) ord.push(await F.auftrag(c, 10));
  const zweit = await F.auftrag(cu[0], 5);                               // zweiter Auftrag desselben Kunden
  const ungepackt = await F.auftrag(cu[1], 3, '');
  const ohnePlz = await F.auftrag(await F.kunde(['Ohne Postleitzahl', '', '', '']), 1);

  // Fahrzeuge
  no(await chef('POST', '/api/touren/vehicles', { name: '' }), 400);
  ok(await chef('POST', '/api/touren/vehicles', { name: 'Sprinter 1', plate: 'k-mu 1', max_packages: 40, driver: 'sami aydin' }));
  ok(await chef('POST', '/api/touren/vehicles', { name: 'Sprinter 2', max_packages: 40, driver: 'Aushilfe Extern' }));
  no(await chef('POST', '/api/touren/vehicles', { name: 'sprinter 1' }), 409);
  let D = await day();
  const [v1, v2] = D.vehicles;
  assert.strictEqual(v1.driver_id, F.sami.id, 'Name wird mit dem Zugang verbunden'); assert.strictEqual(v2.driver_id, null);
  assert.strictEqual(D.open.length, 9);
  assert.match(D.open.find(o => o.id === ohnePlz.id).problem, /Postleitzahl/);

  // Planen
  const both = [{ id: v1.id, driver: 'Sami Aydin' }, { id: v2.id, driver: 'Aushilfe Extern' }], lang = { start: '00:01', end: '23:59' };
  no(await chef('POST', '/api/touren/plan', { day: T.nextWorkday('2020-01-01'), vehicles: both }), 400, /vorbei/);
  no(await chef('POST', '/api/touren/plan', { day: heute, vehicles: [both[0], { id: v2.id, driver: 'Sami Aydin' }] }), 409, /schon für ein anderes/);
  await db.q(`INSERT INTO absences(company_id, user_id, kind, from_date, to_date, status) VALUES ($1,$2,'krank',$3,$3,'gemeldet')`, [F.co.id, F.lena.id, heute]);
  const weg = await chef('POST', '/api/touren/plan', { day: heute, vehicles: [{ id: v1.id, driver: 'Lena Vogt' }] });
  no(weg, 409, /nicht verfügbar/); assert.doesNotMatch(weg.body.error, /krank/i, 'Grund bleibt geheim');
  ok(await chef('POST', `/api/touren/orders/${ord[5].id}/wish`, { deliver_on: '2099-01-05' }));
  const r = ok(await chef('POST', '/api/touren/plan', { day: heute, vehicles: both, ...lang }));
  assert.deepStrictEqual(r.unplanned.map(u => u.order_id), [ohnePlz.id]);
  D = await day();
  assert.strictEqual(D.tours.length, 2);
  const all = () => D.tours.flatMap(x => x.stops.flatMap(s => s.orders.map(o => o.id)));
  assert.strictEqual(all().length, 7); assert.strictEqual(new Set(all()).size, 7);
  assert.ok(!all().includes(ord[5].id), 'Wunschtermin liegt später');
  assert.ok(D.tours.every(x => x.packages <= 40 && x.km > 0));
  const bonn = D.tours.flatMap(x => x.stops).find(s => s.customer_id === cu[0].id);
  assert.deepStrictEqual(bonn.orders.map(o => o.id).sort(), [ord[0].id, zweit.id].sort(), 'ein Halt für zwei Aufträge desselben Kunden');
  ok(await chef('POST', '/api/touren/plan', { day: heute, vehicles: both, ...lang }));
  D = await day(); assert.strictEqual(D.tours.length, 2, 'neu planen ersetzt Entwürfe');
  await Promise.all([1, 2].map(() => chef('POST', '/api/touren/plan', { day: heute, vehicles: both, ...lang })));
  D = await day(); assert.strictEqual(all().length, 7, 'gleichzeitig planen verdoppelt nichts');

  // Von Hand ändern
  let S = D.tours.find(x => x.driver_id === F.sami.id), X = D.tours.find(x => x !== S);
  const mv = X.stops[0].orders[0];
  ok(await chef('POST', `/api/touren/orders/${mv.id}/move`, { tour_id: S.id }));
  D = await day(); S = D.tours.find(x => x.id === S.id);
  assert.ok(S.stops.some(s => s.orders.some(o => o.id === mv.id)));
  assert.deepStrictEqual(S.stops.map(s => s.pos), S.stops.map((_, i) => i + 1));
  if (S.packages > 40) assert.match(S.warnings.join(), /Zu voll/);
  const reihe = S.stops.map(s => s.customer);
  ok(await chef('POST', `/api/touren/tours/${S.id}/shift`, { pos: 1, by: 1 }));
  D = await day(); S = D.tours.find(x => x.id === S.id);
  assert.deepStrictEqual(S.stops.map(s => s.customer).slice(0, 2), [reihe[1], reihe[0]]);
  ok(await chef('POST', `/api/touren/tours/${S.id}/reorder`));
  ok(await chef('POST', `/api/touren/customers/${cu[0].id}`, { from: '08:00', to: '09:00', unload: 20, closed_days: [0] }));
  no(await chef('POST', `/api/touren/customers/${cu[0].id}`, { from: '10:00', to: '09:00' }), 400);

  // Freigeben: erst danach sieht der Fahrer seine Tour, andere sehen sie nie
  assert.deepStrictEqual(ok(await sami('GET', '/api/app/home')).tours, []);
  D = await day(); S = D.tours.find(x => x.id === S.id);
  if (!S.stops.some(s => s.orders.some(o => o.id === ungepackt.id))) ok(await chef('POST', `/api/touren/orders/${ungepackt.id}/move`, { tour_id: S.id }));
  ok(await chef('POST', `/api/touren/tours/${S.id}/release`));
  assert.deepStrictEqual(gesendet.filter(m => m.title === 'Neue Tour für dich').map(m => m.userIds), [[F.sami.id]]);
  const [T1] = ok(await sami('GET', '/api/app/home')).tours;
  assert.strictEqual(T1.id, S.id); assert.deepStrictEqual(ok(await lena('GET', '/api/app/home')).tours, []);
  no(await chef('POST', '/api/touren/plan', { day: heute, vehicles: both }), 409, /freigegebene Tour/);
  assert.match((await chef('GET', '/touren/' + S.id)).body, /Ladeliste/);

  // Losfahren: falsch gezählt, fremde Tour, dann richtig; dieselbe Buchung zweimal
  const os = T1.stops.flatMap(s => s.orders), ready = os.filter(o => o.dn_no), body = { tour_id: S.id, orders: ready.map(o => ({ id: o.id, packages: o.packages })) };
  assert.ok(os.some(o => o.id === ungepackt.id));
  no(await lena.do('tourStart', body), 404);
  no(await sami.do('tourStart', { ...body, orders: body.orders.map((o, i) => (i ? o : { ...o, packages: 99 })) }), 400);
  assert.strictEqual((await db.q('SELECT count(*)::int AS n FROM delivery_notes WHERE handed_at IS NOT NULL')).rows[0].n, 0, 'ganz oder gar nicht');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', key = crypto.randomUUID();
  const s1 = ok(await sami.do('tourStart', { ...body, signature: png }, { key })), s2 = ok(await sami.do('tourStart', { ...body, signature: png }, { key }));
  assert.deepStrictEqual(s1, s2);
  const dns = (await db.q('SELECT * FROM delivery_notes WHERE handed_at IS NOT NULL')).rows;
  assert.strictEqual(dns.length, ready.length); assert.ok(dns.every(d => d.tour === S.no && d.driver === 'Sami Aydin'));
  assert.strictEqual((await db.q('SELECT count(*)::int AS n FROM signatures')).rows[0].n, ready.length);
  assert.strictEqual((await db.q(`SELECT count(*)::int AS n FROM stock_moves WHERE kind='ausgang'`)).rows[0].n, ready.length, 'Bestand nur einmal abgebucht');
  D = await day();
  assert.ok(D.open.some(o => o.id === ungepackt.id), 'nicht Geladenes ist wieder offen');
  no(await chef('POST', `/api/touren/orders/${ready[0].id}/move`, { tour_id: null }), 409);
  no(await chef('POST', `/api/touren/tours/${S.id}/delete`), 409);

  // Zustellen und nicht zustellen
  ok(await sami.do('delivered', { order_id: ready[0].id, received_by: 'Frau Test', lines: [] }));
  no(await lena.do('tourFail', { order_id: ready[1].id, note: 'x' }), 404);
  no(await sami.do('tourFail', { order_id: ready[1].id, note: '' }), 400);
  ok(await sami.do('tourFail', { order_id: ready[1].id, note: 'Geschlossen' }));
  no(await sami.do('tourFail', { order_id: ready[0].id, note: 'x' }), 409);
  D = await day();
  const zurueck = D.open.find(o => o.id === ready[1].id);
  assert.ok(zurueck && zurueck.returned);

  // Zweiter Versuch auf der anderen Tour: kein zweiter Warenausgang
  X = D.tours.find(x => x.id === X.id) || null;
  if (!X) { ok(await chef('POST', '/api/touren/plan', { day: heute, vehicles: [both[1]], ...lang })); D = await day(); X = D.tours.find(x => x.vehicle_id === v2.id); }
  else if (!X.stops.some(s => s.orders.some(o => o.id === ready[1].id))) ok(await chef('POST', `/api/touren/orders/${ready[1].id}/move`, { tour_id: X.id }));
  ok(await chef('POST', `/api/touren/tours/${X.id}/release`));
  const vor = (await db.q(`SELECT count(*)::int AS n FROM stock_moves WHERE kind='ausgang'`)).rows[0].n;
  no(await chef('POST', `/api/touren/tours/${X.id}/start`, { orders: [{ id: ready[1].id, packages: ready[1].packages }] }), 400, /wer die Ware/);
  ok(await chef('POST', `/api/touren/tours/${X.id}/start`, { staff_id: F.staff, orders: [{ id: ready[1].id, packages: ready[1].packages }] }));
  assert.strictEqual((await db.q(`SELECT count(*)::int AS n FROM stock_moves WHERE kind='ausgang'`)).rows[0].n, vor);
  assert.strictEqual((await db.q('SELECT driver FROM delivery_notes WHERE order_id=$1', [ready[1].id])).rows[0].driver, 'Aushilfe Extern');
  ok(await sami.do('delivered', { order_id: ready[1].id, received_by: 'Herr Test', lines: [] }));
  assert.strictEqual((await day()).tours.find(x => x.id === X.id).state, 'fertig');

  // Storno nimmt den Auftrag von der Tour; Zeiten gehören in Auskunft und Löschung
  ok(await chef('POST', '/api/touren/plan', { day: '2099-01-05', vehicles: both, ...lang }));
  const neu = await F.auftrag(cu[4], 1, '');
  D = await day('2099-01-05'); assert.ok(D.tours.length);
  ok(await chef('POST', `/api/touren/orders/${neu.id}/move`, { tour_id: D.tours[0].id }));
  ok(await chef('POST', `/api/documents/${neu.id}/action`, { action: 'cancel' }));
  assert.strictEqual((await db.q('SELECT count(*)::int AS n FROM tour_orders WHERE order_id=$1', [neu.id])).rows[0].n, 0);
  assert.strictEqual(ok(await chef('GET', `/api/customers/${cu[0].id}/export`)).lieferzeiten.annahme_ab, '08:00');
  await F.run(c => require('../src/ops').eraseCustomer(c, F.ctx, cu[0].id));
  assert.strictEqual((await db.q('SELECT count(*)::int AS n FROM delivery_prefs')).rows[0].n, 0);

  // Automatik: ab 16 Uhr für den nächsten Werktag, nur ein Mal, nur als Entwurf
  await db.q('DELETE FROM tours WHERE day > $1', [heute]);
  const auto = iso => db.tx(c => T.autoPlan(c, { company: F.co, user: null, label: 'Automatik' }, new Date(iso)));
  const fr = (() => { const d = new Date(heute + 'T15:30:00Z'); while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1); return d; })(), mo = T.nextWorkday(fr.toISOString().slice(0, 10));
  assert.strictEqual(new Date(mo).getUTCDay(), 1, 'von Freitag auf Montag');
  assert.strictEqual(await auto(new Date(+fr - 6 * 36e5)), 0, 'vormittags nicht');
  assert.strictEqual(await auto(fr), 1);
  D = await day(mo); assert.ok(D.tours.length && D.tours.every(x => x.state === 'entwurf'));
  for (const x of D.tours) ok(await chef('POST', `/api/touren/tours/${x.id}/delete`));
  assert.strictEqual(await auto(fr), 0, 'gelöschte Vorschläge kommen nicht wieder');

  // Fremde Firma sieht und ändert nichts
  const other = (await db.q(`INSERT INTO companies(name) VALUES ('Andere') RETURNING *`)).rows[0];
  await db.q('UPDATE memberships SET company_id=$2 WHERE user_id=$1', [F.lena.id, other.id]);
  const fremd = await client('lena@touren.demo');
  no(await fremd('POST', `/api/touren/tours/${S.id}/release`), 404); no(await fremd('POST', `/api/touren/orders/${ord[2].id}/move`, { tour_id: null }), 404);
  assert.strictEqual((await fremd('GET', '/touren/' + S.id)).status, 404);
  assert.deepStrictEqual(ok(await fremd('GET', '/api/touren')).tours, []);
});
