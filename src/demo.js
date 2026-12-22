'use strict';
// Beispielfirma mit erfundenen Daten über die letzten 11 Monate.
// Die Daten laufen durch dieselbe Fachlogik wie echte Eingaben; zum Schluss prüfen die echten Zeitregeln den Bestand.
// E-Mails einer Beispielfirma werden nie verschickt (Status "ohne_versand").
const { tx } = require('./db');
const ops = require('./ops');
const R = require('./regal');
const { PRESETS, SAMPLE_CUSTOMERS } = require('./catalog');

const MORE = [
  ['Bäckerei Aydın', 'Murat Aydın', 'Köln'], ['Kanzlei Richter & Partner', 'Sabine Richter', 'Bonn'],
  ['Familie Neumann', 'Thomas Neumann', 'Pulheim'], ['Kita Sonnenschein e. V.', 'Julia Hartmann', 'Hürth'],
  ['Autohaus Kaya', 'Deniz Kaya', 'Leverkusen'], ['Zahnarztpraxis Klein', 'Dr. Felix Klein', 'Köln'],
  ['Familie Schmitz', 'Petra Schmitz', 'Frechen'], ['Fitnessstudio Pulse', 'Kevin Braun', 'Köln'],
  ['WEG Rheinblick', 'Hausverwaltung Lange', 'Bonn'], ['Restaurant Bosporus', 'Ali Demir', 'Köln'],
  ['Familie Arslan', 'Zeynep Arslan', 'Bergheim'], ['Steuerbüro Vogel', 'Martin Vogel', 'Brühl'],
  ['Pflegedienst Lebensfreude', 'Monika Weber', 'Kerpen'], ['Familie Koch', 'Stefan Koch', 'Köln'],
  ['Elektro Şahin', 'Burak Şahin', 'Dormagen'], ['Galerie Weiß', 'Claudia Weiß', 'Düsseldorf'],
];

// Reproduzierbarer Zufall, damit die Beispielfirma immer gleich aussieht.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// Vermietete Regalplätze für die Lebensmittel-Beispielfirma: Vormonate bezahlt, der laufende Monat wartet auf Freigabe
async function sampleRentals(c, ctx) {
  const co = ctx.company, t = R.today();
  await R.addLocations(c, ctx, { prefix: 'R-', from: 1, to: 16, name: 'Halle 2, Palettenregal' });
  const loc = async (a, b) => (await c.query('SELECT id FROM locations WHERE company_id=$1 AND code BETWEEN $2 AND $3', [co.id, a, b])).rows.map(x => x.id);
  const list = [
    ['Beispiel Feinkost GmbH', 'Köln', 'R-01', 'R-05', -3, 'Konserven auf Europaletten'],
    ['Muster Getränkevertrieb', 'Hürth', 'R-06', 'R-08', -2, 'Getränkekisten', 1],
    ['Beispiel Naturkost eG', 'Bonn', 'R-10', 'R-11', 1, 'Trockenware'],
  ];
  for (const [name, city, a, b, begin, goods, last] of list) {
    const start = R.monthStart(t, begin), at = new Date(Math.min(Date.parse(start) - 10 * ops.DAY, Date.now() - ops.DAY));
    const { customer } = await ops.createCustomer(c, ctx, { name, city, street: 'Musterstraße 1', source: 'Telefon' }, { at });
    const { id } = await R.createRental(c, ctx, { customer_id: customer.id, location_ids: await loc(a, b), price: 18, start_date: start, end_date: last ? R.monthEnd(t, last) : '', goods });
    const past = async when => {
      await c.query(`UPDATE activity_log SET created_at=$2 WHERE company_id=$1 AND created_at > now() - interval '1 minute'`, [co.id, when]);
      await c.query(`UPDATE audit_log SET created_at=$2 WHERE company_id=$1 AND created_at > now() - interval '1 minute'`, [co.id, when]);
    };
    await past(at);
    for (let m = begin; m < 0; m++) {
      const when = new Date(R.monthStart(t, m) + 'T09:00:00Z');
      const { document: d } = await R.bill(c, ctx, id, when), paid = new Date(when.getTime() + 8 * ops.DAY);
      await past(when);
      await c.query(`UPDATE documents SET status='bezahlt', paid=gross, paid_at=$2 WHERE id=$1`, [d.id, paid]);
      await c.query('INSERT INTO payments(company_id, document_id, amount, paid_at, created_by) VALUES ($1,$2,$3,$4,$5)', [co.id, d.id, d.gross, paid, ctx.user.id]);
    }
  }
}

async function createDemoCompany(user, presetKey, ip) {
  const P = PRESETS[presetKey];
  return tx(async c => {
    // Alte Beispielfirma dieses Nutzers ersetzen
    const old = await c.query(
      `SELECT co.id FROM companies co JOIN memberships m ON m.company_id=co.id AND m.user_id=$1 WHERE co.is_demo AND co.wh_style <> 'muster'`, [user.id]);
    for (const o of old.rows) {
      const others = (await c.query('SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND user_id<>$2', [o.id, user.id])).rows[0].n;
      if (others === 0) {
        await c.query('DELETE FROM documents WHERE company_id=$1', [o.id]);
        await c.query('DELETE FROM companies WHERE id=$1', [o.id]);
      }
    }
    const co = (await c.query(
      `INSERT INTO companies(name, city, street, zip, email, phone, preset, is_demo, setup_done, tax_no, iban, bank, review_url, website_hero)
       VALUES ($1,'Köln','Musterstraße 12','50667','info@beispielfirma.de','0221 123 456',$2,true,true,'214/5678/9012','DE02 1203 0000 0000 2020 51','Beispielbank',
               'https://g.page/r/beispiel/review',$3) RETURNING *`,
      [`Beispielfirma ${P.label}`, presetKey, P.hero])).rows[0];
    await c.query(`INSERT INTO memberships(user_id, company_id, role) VALUES ($1,$2,'owner')`, [user.id, co.id]);
    const services = [];
    for (const [i, [name, price, unit]] of P.services.entries()) {
      services.push((await c.query('INSERT INTO services(company_id, name, price, unit, position) VALUES ($1,$2,$3,$4,$5) RETURNING *', [co.id, name, price, unit, i])).rows[0]);
    }
    // Erfundene Einkaufspreise, damit die Gewinn-Auswertung etwas zeigt
    for (const [i, x] of services.entries()) {
      await c.query(`INSERT INTO cost_prices(company_id, service, valid_from, price, created_by) VALUES ($1,$2,'2020-01-01',$3,$4)`, [co.id, x.name, ops.r2(x.price * [0.62, 0.81, 0.54, 0.73][i % 4]), user.id]);
    }
    const ctx = { company: co, user, ip, silent: true };
    const rand = rng(42);
    const DAY = ops.DAY;
    const now = Date.now();
    // Branchen mit eigenen Beispielkunden (z. B. Lebensmittel-Großhandel) nutzen diese statt der allgemeinen Liste.
    const base = P.customers ? [] : SAMPLE_CUSTOMERS;
    const people = [
      ...base,
      ...(P.customers || MORE).map(([name, contact, city]) => ({
        name, contact, city, source: ['Website', 'Google', 'Empfehlung', 'Telefon', 'WhatsApp', 'Terminbuchung'][Math.floor(rand() * 6)],
        email: contact.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '') + '@beispiel.de',
        phone: '0221 ' + String(100 + Math.floor(rand() * 899)) + ' ' + String(1000 + Math.floor(rand() * 8999)),
      })),
    ];
    // Ältester Kunde vor ~330 Tagen, neuester heute.
    // Alter in Tagen je Kunde (ältester zuerst); die jüngsten zeigen offene Vorgänge.
    const AGES = [330, 312, 294, 276, 258, 240, 222, 204, 186, 168, 150, 132, 114, 96, 78, 60, 45, 33, 24, 17, 11, 6, 2, 1];
    const ages = people.map((_, i) => AGES[i] ?? 1);
    const at = d => new Date(now - d * DAY + Math.floor(rand() * 8 + 8) * 3600e3);
    const L = async (flow, text, ts, human = false) =>
      c.query('INSERT INTO activity_log(company_id, flow, text, human, user_id, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
        [co.id, flow, text, human, human ? user.id : null, ts]);

    for (const [i, p] of people.entries()) {
      const age = ages[i];
      const t0 = at(age);
      const svc = services[Math.floor(rand() * services.length)];
      const { customer: cu } = await ops.createCustomer(c, ctx, { ...p, consent: rand() > 0.2 }, { at: t0 });
      await c.query('UPDATE activity_log SET created_at=$2 WHERE company_id=$1 AND created_at > now() - interval \'1 minute\'', [co.id, t0]);
      await c.query('UPDATE audit_log SET created_at=$2 WHERE company_id=$1 AND created_at > now() - interval \'1 minute\'', [co.id, t0]);
      const qty = svc.unit === 'Monat' ? 3 : svc.unit === 'Termin' || svc.unit === 'Einsatz' || svc.unit === 'Palette' || svc.unit === 'Lieferung' ? 1 + Math.floor(rand() * 3) : svc.unit === 'Karton' ? 10 * (1 + Math.floor(rand() * 5)) : 1;
      const offer = await ops.createDoc(c, ctx, 'Angebot', cu, { service: svc.name, unit: svc.unit, qty, price: svc.price, status: 'Entwurf', at: t0 });
      await L(2, `Angebotsentwurf ${offer.no} über ${ops.eur(offer.gross)} für ${cu.name} vorbereitet, wartet auf Freigabe`, t0);

      // Neueste 2: Entwurf wartet auf Freigabe
      if (age <= 2) continue;
      const tSent = new Date(t0.getTime() + DAY);
      await c.query(`UPDATE documents SET status='gesendet', date=$2 WHERE id=$1`, [offer.id, tSent]);
      await c.query(`UPDATE customers SET stage='Angebot' WHERE id=$1`, [cu.id]);
      await L(2, `Angebot ${offer.no} an ${cu.name} freigegeben`, tSent, true);
      // Nächste: Angebot offen (Nachfassen greift über die echte Zeitregel)
      if (age <= 9) continue;
      // Jeder fünfte lehnt ab
      if (i % 5 === 3) {
        await c.query(`UPDATE documents SET status='abgelehnt' WHERE id=$1`, [offer.id]);
        continue;
      }
      const tAcc = new Date(tSent.getTime() + (2 + Math.floor(rand() * 4)) * DAY);
      await c.query(`UPDATE documents SET status='angenommen' WHERE id=$1`, [offer.id]);
      const ab = await ops.createDoc(c, ctx, 'Auftrag', cu, { service: svc.name, unit: svc.unit, qty, price: svc.price, status: 'in Arbeit', from: offer.no, at: tAcc });
      await c.query(`UPDATE customers SET stage='Auftrag' WHERE id=$1`, [cu.id]);
      await L(4, `${cu.name} hat ${offer.no} angenommen: Auftrag ${ab.no} automatisch angelegt`, tAcc);
      if (age <= 16) continue;
      const tFin = new Date(tAcc.getTime() + (3 + Math.floor(rand() * 8)) * DAY);
      await c.query(`UPDATE documents SET status='erledigt' WHERE id=$1`, [ab.id]);
      const re = await ops.createDoc(c, ctx, 'Rechnung', cu, { service: svc.name, unit: svc.unit, qty, price: svc.price, status: 'offen', from: ab.no, at: tFin });
      await c.query(`UPDATE customers SET stage='Kunde' WHERE id=$1`, [cu.id]);
      await L(5, `Auftrag ${ab.no} erledigt: Rechnung ${re.no} über ${ops.eur(re.gross)} automatisch erstellt`, tFin);
      // Einige Rechnungen bleiben offen (für Mahnwesen und offene Posten)
      if ((age <= 60 && i % 2 !== 0) || i === 4 || i === 11) {
        // Die Erinnerung ging damals pünktlich raus; ältere Rechnungen warten jetzt auf die 1. Mahnung
        const tRem = new Date(re.due.getTime() + 3 * DAY);
        if (tRem < now - 7 * DAY) {
          await c.query('UPDATE documents SET reminded=1, dun_at=$2 WHERE id=$1', [re.id, tRem]);
          await c.query('INSERT INTO dunnings(company_id, document_id, level, open, pay_until, mailed, created_at) VALUES ($1,$2,1,$3,$4,true,$5)', [co.id, re.id, re.gross, new Date(tRem.getTime() + 7 * DAY), tRem]);
          await L(7, `Zahlungserinnerung zu ${re.no} an ${cu.name} per E-Mail erstellt`, tRem);
        }
        continue;
      }
      const tPaid = new Date(Math.min(tFin.getTime() + (4 + Math.floor(rand() * 14)) * DAY, now - DAY));
      await c.query(`UPDATE documents SET status='bezahlt', paid=gross, paid_at=$2 WHERE id=$1`, [re.id, tPaid]);
      await c.query('INSERT INTO payments(company_id, document_id, amount, paid_at, created_by) VALUES ($1,$2,$3,$4,$5)', [co.id, re.id, re.gross, tPaid, user.id]);
      await L(6, `Zahlung ${ops.eur(re.gross)} von ${cu.name} gebucht, ${re.no} bezahlt`, tPaid, true);
      await L(8, `Dankes-E-Mail mit Bewertungslink an ${cu.name} erstellt`, tPaid);
    }
    if (presetKey === 'lebensmittel') await sampleRentals(c, ctx);
    // Echte Zeitregeln auf den Bestand anwenden (Nachfassen, Zahlungserinnerung)
    await ops.runTimedRules(c, ctx);
    await ops.audit(c, ctx, 'Beispielfirma mit erfundenen Daten angelegt');
    return co.id;
  });
}

module.exports = { createDemoCompany };
