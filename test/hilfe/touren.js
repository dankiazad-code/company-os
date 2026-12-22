'use strict';
// Erfundene Firma für Tests und Vorführung der Tourenplanung: Kunden rund um Köln, Ware im Lager, gepackte Aufträge.
const ops = require('../../src/ops');
const L = require('../../src/lager');
const A = require('../../src/auth');

const KUNDEN = [
  ['Musterladen Bonn', 'Sternstraße 11', '53111', 'Bonn'], ['Feinkost Beispiel', 'Schildergasse 5', '50667', 'Köln'], ['Markt am Muster', 'Hauptstraße 8', '51465', 'Bergisch Gladbach'],
  ['Musterkiosk Düsseldorf', 'Königsallee 3', '40212', 'Düsseldorf'], ['Beispiel Frischemarkt', 'Kaiserstraße 20', '41061', 'Mönchengladbach'], ['Testkauf Leverkusen', 'Breidenbachstraße 4', '51373', 'Leverkusen'],
  ['Muster & Söhne Markt', 'Adalbertstraße 9', '52062', 'Aachen'], ['Hotel Beispielhof', 'Rheinallee 7', '53173', 'Bonn'], ['Restaurant Musterteller', 'Marktplatz 2', '50321', 'Brühl'],
];
async function firma(db, { pw = 'FahrerPasswort1' } = {}) {
  const h = A.hashPassword(pw);
  const co = (await db.q(`INSERT INTO companies(name, street, zip, city, setup_done, is_demo) VALUES ('Muster Import · Demo','Demoweg 4','50829','Köln',true,true) RETURNING *`)).rows[0];
  const person = async (email, name, role) => {
    const u = (await db.q('INSERT INTO users(email, name, password_hash, must_change_pw) VALUES ($1,$2,$3,false) RETURNING *', [email, name, h])).rows[0];
    await db.q('INSERT INTO memberships(user_id, company_id, role) VALUES ($1,$2,$3)', [u.id, co.id, role]); return u;
  };
  const chef = await person('chef@touren.demo', 'Mira Kaya', 'owner'), sami = await person('sami@touren.demo', 'Sami Aydin', 'member'), lena = await person('lena@touren.demo', 'Lena Vogt', 'member');
  const ctx = { company: co, user: chef, label: chef.name }, run = fn => db.tx(c => fn(c, ctx));
  const x = await run(async c => {
    const art = await L.addArticle(c, ctx, { sku: 'OL-01', name: 'Oliven grün 720 g', unit: 'Karton', per_unit: 6, base_unit: 'Glas', price: 18 });
    const lager = await L.addLocation(c, ctx, { code: 'A-01', name: 'Halle A', kind: 'lager' }), versand = await L.addLocation(c, ctx, { code: 'V-01', name: 'Versand', kind: 'versand' });
    const staff = await L.addStaff(c, ctx, { name: 'Tom Brandt', role: 'Versand' });
    const id = async (t, col, v) => (await c.query(`SELECT id FROM ${t} WHERE company_id=$1 AND ${col}=$2`, [co.id, v])).rows[0].id;
    const r = { art: await id('articles', 'sku', 'OL-01'), lager: await id('locations', 'code', 'A-01'), versand: await id('locations', 'code', 'V-01'), staff: await id('staff', 'name', 'Tom Brandt') };
    await L.addPurchaseOrder(c, ctx, { article_id: r.art, supplier: 'Musterlieferant', qty_units: 900 });
    await L.receive(c, ctx, await id('purchase_orders', 'supplier', 'Musterlieferant'), { staff_id: r.staff, qty_units: 900, location_id: r.lager, batch: 'OL-1', best_before: '2030-12-31' });
    return r;
  });
  const kunde = ([name, street, zip, city]) => run(async c => { const r = await ops.createCustomer(c, ctx, { name, street, zip, city, phone: '0221 000000', source: 'Empfehlung' }); return r.customer || r; });
  // bis: '' nur Auftrag, 'dn' gepackt mit Lieferschein
  const auftrag = (cu, qty, bis = 'dn') => run(async c => {
    const o = (await ops.createOrder(c, ctx, { customerId: cu.id, lines: [{ article_id: x.art, qty, price: 18 }] })).order;
    if (bis !== 'dn') return o;
    await L.allocate(c, ctx, o.id, { to_loc: x.versand });
    const p = (await c.query('SELECT * FROM picks WHERE order_id=$1', [o.id])).rows[0];
    await L.confirmPick(c, ctx, p.id, { staff_id: x.staff, qty_units: p.qty_units });
    await L.createDeliveryNote(c, ctx, p.id, { staff_id: x.staff });
    return o;
  });
  return { co, chef, sami, lena, ctx, run, kunde, auftrag, pw, ...x };
}
module.exports = { firma, KUNDEN };
