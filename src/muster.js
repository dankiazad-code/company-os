'use strict';
// Musterlauf für die Vorführung: eine eigene Musterfirma mit erfundenen Daten, in der der Oliven-Auftrag
// Station für Station live durchgespielt wird. Alles läuft über dieselbe Fachlogik wie bei echten Firmen.
// Erneutes Anlegen ersetzt die alte Musterfirma vollständig (echte Firmen werden nie berührt).
const ops = require('./ops');
const L = require('./lager');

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

// addUser: Funktion aus dem Server, die einen Zugang mit Startpasswort anlegt
async function createMusterlauf(c, { user, ip }, { guestEmail, guestName } = {}, addUser) {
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
  const art = await L.addArticle(c, ctx, { sku: 'DEMO-OL-01', name: 'Grüne Oliven im Glas', unit: 'Karton', per_unit: 12, base_unit: 'Gläser', track_batch: true, price: 38.4 });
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

  // Vorführbereiter Zugang für die Geschäftsführung (Rolle Mitarbeiter, Startpasswort nur einmal angezeigt)
  const guest = await addUser(c, ctx, { name: guestName || 'Geschäftsführung (Gast)', email: guestEmail || GUEST_DEFAULT, role: 'member' });
  await ops.audit(c, ctx, 'Musterlauf Oliven vorbereitet: Kundenauftrag, Einkaufsbestellung, Lagerplätze, Lager-Team');
  return { companyId: co.id, orderNo: order.no, guestEmail: guestEmail || GUEST_DEFAULT, tempPassword: guest.tempPassword, existing: guest.existing, replaced: !!replaced };
}

module.exports = { createMusterlauf, GUEST_DEFAULT, NAME };
