'use strict';
// Musterlauf für die Vorführung: eine eigene Musterfirma mit erfundenen Daten, in der der Oliven-Auftrag
// Station für Station live durchgespielt wird. Alles läuft über dieselbe Fachlogik wie bei echten Firmen.
// Erneutes Anlegen ersetzt die alte Musterfirma vollständig (echte Firmen werden nie berührt).
const ops = require('./ops');
const L = require('./lager');
const N = require('./nachbestellung');
const { seedTeam } = require('./team-muster');
const X = require('./ablauf');

const NAME = 'Musterhandel West · Demo';
const GUEST_DEFAULT = 'geschaeftsfuehrung@musterhandel.demo';

async function removeOld(c) {
  const old = (await c.query(`SELECT id FROM companies WHERE is_demo AND wh_style='muster'`)).rows;
  for (const o of old) {
    const guests = (await c.query(
      `SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id AND m.company_id=$1
        WHERE NOT u.is_platform_admin AND NOT EXISTS (SELECT 1 FROM memberships m2 WHERE m2.user_id=u.id AND m2.company_id<>$1)`, [o.id])).rows;
    await c.query('DELETE FROM documents WHERE company_id=$1', [o.id]);
    await c.query('DELETE FROM companies WHERE id=$1', [o.id]);
    // Gast-Zugänge, die nur zur alten Musterfirma gehörten, verschwinden mit ihr
    for (const g of guests) await c.query('DELETE FROM users WHERE id=$1', [g.id]);
  }
  return old.length;
}

// Zweiter Musterauftrag mit drei Artikeln. Die Ware liegt auf einem eigenen Platz, damit der Oliven-Ablauf bei null beginnt.
// Vom Ajvar liegen zwei Chargen auf demselben Platz: zugeteilt wird zuerst die mit dem kürzeren MHD.
async function addSecondOrder(c, ctx, oliven) {
  const co = ctx.company;
  const inMonths = n => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + n, 1); return d.toISOString().slice(0, 10); };
  const ajvar = await L.addArticle(c, ctx, { sku: 'DEMO-AJ-01', name: 'Ajvar mild', unit: 'Karton', per_unit: 12, base_unit: 'Gläser', track_batch: true, price: 29.4, vat_rate: 7 });
  const bulgur = await L.addArticle(c, ctx, { sku: 'DEMO-BU-01', name: 'Bulgur', unit: 'Karton', per_unit: 10, base_unit: 'Beutel', track_batch: true, price: 16.5, vat_rate: 7 });
  const loc = await L.addLocation(c, ctx, { code: 'B-01', name: 'Halle B, Regal 01', kind: 'lager' });
  const mira = (await c.query(`SELECT id FROM staff WHERE company_id=$1 AND name='Mira Kaya'`, [co.id])).rows[0];
  for (const [a, supplier, qty, batch, months] of [
    [oliven, 'Olivenhof · Demo', 6, 'OL-D02', 24], [ajvar, 'Paprikahof · Demo', 3, 'AJ-D01', 6], [ajvar, 'Paprikahof · Demo', 10, 'AJ-D02', 14], [bulgur, 'Mühle Muster · Demo', 8, 'BU-D01', 12]]) {
    const po = await L.addPurchaseOrder(c, ctx, { article_id: a.id, supplier, qty_units: qty });
    await L.receive(c, ctx, po.id, { location_id: loc.id, staff_id: mira.id, qty_units: qty, batch, best_before: inMonths(months) });
  }
  const { customer: cu } = await ops.createCustomer(c, ctx, { name: 'Musterladen Mitte · Demo', contact: 'Warenannahme', street: 'Demoplatz 2', zip: '00000', city: 'Musterstadt', source: 'Telefon' });
  const { order } = await ops.createOrder(c, ctx, { customerId: cu.id, ref: 'DEMO-B-2001', lines: [
    { article_id: oliven.id, qty: 2 }, { article_id: ajvar.id, qty: 5 }, { article_id: bulgur.id, qty: 3 }] });
  // Nach diesem Auftrag sind noch 5 Kartons Bulgur verfügbar: Das System schlägt von selbst eine Nachbestellung vor
  await N.setRule(c, ctx, bulgur.id, { reorder_at: 5, reorder_qty: 20, supplier: 'Mühle Muster · Demo' });
  await N.setRule(c, ctx, ajvar.id, { reorder_at: 4, reorder_qty: 10, supplier: 'Paprikahof · Demo' });
  await N.check(c, ctx);
  // Eine Charge läuft in wenigen Tagen ab, eine ist es schon: Das zeigt die Ablaufwarnung
  const inDays = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const hummus = await L.addArticle(c, ctx, { sku: 'DEMO-HU-01', name: 'Hummus natur', unit: 'Karton', per_unit: 6, base_unit: 'Becher', track_batch: true, price: 14.4, vat_rate: 7 });
  for (const [qty, batch, days] of [[2, 'HU-D01', -3], [6, 'HU-D02', 5], [9, 'HU-D03', 24]]) {
    const po = await L.addPurchaseOrder(c, ctx, { article_id: hummus.id, supplier: 'Feinkost Muster · Demo', qty_units: qty });
    await L.receive(c, ctx, po.id, { location_id: loc.id, staff_id: mira.id, qty_units: qty, batch, best_before: inDays(days) });
  }
  await X.check(c, ctx);
  return order;
}

// addUser: Funktion aus dem Server, die einen Zugang mit Startpasswort anlegt
async function createMusterlauf(c, { user, ip }, { guestEmail, guestName, zweiter = false } = {}, addUser) {
  const replaced = await removeOld(c);
  const co = (await c.query(
    `INSERT INTO companies(name, city, street, zip, email, phone, preset, is_demo, setup_done, wh_style, vat_rate)
     VALUES ($1,'Musterstadt','Lagerweg 1','00000','info@musterhandel.demo','',$2,true,true,'muster',7) RETURNING *`,
    [NAME, 'lebensmittel'])).rows[0];
  const ctx = { company: co, user, ip, silent: true };
  // Der Administrator, der den Musterlauf anlegt, kann die Musterfirma direkt öffnen
  await c.query(`INSERT INTO memberships(user_id, company_id, role) VALUES ($1,$2,'owner')`, [user.id, co.id]);
  await ops.audit(c, ctx, replaced ? 'Musterfirma neu angelegt (alte Musterfirma ersetzt)' : 'Musterfirma angelegt');

  // Stammdaten aus dem Drehbuch
  const art = await L.addArticle(c, ctx, { sku: 'DEMO-OL-01', name: 'Grüne Oliven im Glas', unit: 'Karton', per_unit: 12, base_unit: 'Gläser', track_batch: true, price: 38.4, vat_rate: 7 });
  await L.addLocation(c, ctx, { code: 'A-03', name: 'Halle A, Regal 03', kind: 'lager' });
  await L.addLocation(c, ctx, { code: 'V-01', name: 'Bereitstellung Versandtor 1', kind: 'versand' });
  for (const [name, role] of [['Mira Kaya', 'Wareneingang'], ['Deniz Aras', 'Kommissionierung'], ['Nora Demir', 'Versand']]) await L.addStaff(c, ctx, { name, role });
  await L.addPurchaseOrder(c, ctx, { article_id: art.id, supplier: 'Olivenhof · Demo', qty_units: 10 });

  // Die Bestellung des Kunden läuft wie im echten Betrieb: Kunde, Angebot, Freigabe, Annahme, Auftrag
  const { customer: cu } = await ops.createCustomer(c, ctx, {
    name: 'Musterladen West · Demo', contact: 'Warenannahme', street: 'Demoweg 4', zip: '00000', city: 'Musterstadt', source: 'Telefon',
    note: 'Lieferhinweis: Warenannahme Hinterhof',
  });
  const svc = (await c.query('SELECT * FROM services WHERE company_id=$1 AND name LIKE $2', [co.id, 'DEMO-OL-01 ·%'])).rows[0];
  const an = await ops.createDoc(c, ctx, 'Angebot', cu, { service: svc.name, unit: svc.unit, qty: 4, price: svc.price, status: 'Entwurf' });
  await ops.docAction(c, ctx, an.id, 'release');
  await ops.docAction(c, ctx, an.id, 'accept');
  const order = (await c.query(`SELECT * FROM documents WHERE company_id=$1 AND type='Auftrag'`, [co.id])).rows[0];

  const second = zweiter ? await addSecondOrder(c, ctx, art) : null;

  await seedTeam(c, ctx);
  // Erfundene Einkaufspreise für die Gewinn-Auswertung; der Gast-Zugang (Mitarbeiter) sieht sie nicht
  await c.query(`INSERT INTO cost_prices(company_id, article_id, valid_from, price, created_by)
                 SELECT a.company_id, a.id, '2020-01-01', v.price, $2 FROM articles a JOIN (VALUES ('DEMO-OL-01', 26.9), ('DEMO-AJ-01', 19.8), ('DEMO-BU-01', 12.6), ('DEMO-HU-01', 9.8)) v(sku, price) ON v.sku = a.sku WHERE a.company_id = $1`, [co.id, user.id]);

  // Vorführbereiter Zugang für die Geschäftsführung (Rolle Mitarbeiter, Startpasswort nur einmal angezeigt)
  const guest = await addUser(c, ctx, { name: guestName || 'Geschäftsführung (Gast)', email: guestEmail || GUEST_DEFAULT, role: 'member' });
  await ops.audit(c, ctx, 'Musterlauf Oliven vorbereitet: Kundenauftrag, Einkaufsbestellung, Lagerplätze, Lager-Team');
  return { companyId: co.id, orderNo: order.no, secondOrderNo: second ? second.no : null, guestEmail: guestEmail || GUEST_DEFAULT, tempPassword: guest.tempPassword, existing: guest.existing, replaced: !!replaced };
}

module.exports = { createMusterlauf, GUEST_DEFAULT, NAME };
