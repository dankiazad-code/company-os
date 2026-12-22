'use strict';
// Tourenplanung: offene Lieferungen auf Fahrzeuge verteilen, Reihenfolge und Zeiten rechnen, Touren freigeben und fahren.
// Rechenkern in touren-plan.js, Entfernungen in geo/ (eigene Postleitzahlen-Tabelle, kein Kartendienst).
const ops = require('./ops');
const L = require('./lager');
const push = require('./push');
const geo = require('./geo');
const P = require('./touren-plan');
const { UserError, str, audit, log } = ops;

const FLOW = 50;
const TZ = 'Europe/Berlin';
const MAX_STOPS = 200;
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
const today = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: TZ });
const nowMin = (d = new Date()) => { const [h, m] = d.toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':'); return +h * 60 + +m; };
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = day => new Date(day + 'T12:00:00Z').getUTCDay();
const fmtDay = day => day.split('-').reverse().join('.');
const hm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const lock = (c, co) => c.query(`SELECT pg_advisory_xact_lock(hashtext('touren:' || $1::text))`, [co.id]);

function dayOf(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || isNaN(new Date(s + 'T12:00:00Z')) || new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) !== s) throw new UserError('Bitte einen gültigen Tag wählen.');
  return s;
}
function minutes(v, name, empty = null) {
  if (v === '' || v == null) { if (empty !== undefined) return empty; throw new UserError(`${name}: Bitte eine Uhrzeit eingeben.`); }
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v));
  if (!m) throw new UserError(`${name}: Bitte eine Uhrzeit wie 07:30 eingeben.`);
  return +m[1] * 60 + +m[2];
}
const whole = (v, name, min, max) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${name}: Bitte eine ganze Zahl von ${min} bis ${max} eingeben.`); return n; };

// ---------- Daten ----------
const settings = async (c, co) => (await c.query('SELECT start_min, end_min FROM tour_settings WHERE company_id=$1', [co.id])).rows[0] || { start_min: 420, end_min: 1080 };
function depotOf(co) {
  const p = geo.locate(co);
  if (p.problem) throw new UserError(`Für die Tourenplanung fehlt der Startort. ${p.problem}. Bitte unter „Firma & Preise“ die Postleitzahl der Firma eintragen.`);
  return p;
}
const members = async (c, co) => (await c.query(`SELECT u.id, COALESCE(NULLIF(u.name,''), u.email) AS name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=$1 AND u.active ORDER BY 2`, [co.id])).rows;
// Freier Name oder Person mit Zugang; nur ein eindeutiger Treffer wird verknüpft
async function driverOf(c, co, name) {
  const n = str(name, 120);
  if (!n) return { id: null, name: '' };
  const hits = (await members(c, co)).filter(m => m.name.toLowerCase() === n.toLowerCase());
  return hits.length === 1 ? { id: hits[0].id, name: hits[0].name } : { id: null, name: n };
}
// Urlaub und Krankmeldung kommen aus dem Schichtplan; der Grund wird hier nie angezeigt
async function awayOn(c, co, day) {
  if (!(await c.query(`SELECT to_regclass('absences') AS t`)).rows[0].t) return new Set();
  return new Set((await c.query(`SELECT user_id FROM absences WHERE company_id=$1 AND status IN ('genehmigt','gemeldet','gesehen') AND $2::date BETWEEN from_date AND to_date`, [co.id, day])).rows.map(r => r.user_id));
}

const ORDER_SQL = `
  SELECT d.id, d.no, d.date, d.ship_hint, d.status, cu.id AS customer_id, cu.name AS customer, cu.street, cu.zip, cu.city, cu.phone, cu.anonymized,
         p.status AS pick, dn.id AS dn_id, dn.no AS dn_no, dn.handed_at, dn.delivered_at, dn.driver AS dn_driver, dn.tour AS dn_tour,
         COALESCE(dn.packages, p.qty_units, (SELECT ceil(sum(l.qty))::int FROM document_lines l WHERE l.document_id=d.id AND l.article_id IS NOT NULL), 0) AS packages,
         w.deliver_on::text AS deliver_on, f.from_min, f.to_min, COALESCE(f.unload_min, 15) AS unload_min, COALESCE(f.closed_days, '{}') AS closed_days
    FROM documents d JOIN customers cu ON cu.id=d.customer_id
    LEFT JOIN picks p ON p.order_id=d.id LEFT JOIN delivery_notes dn ON dn.pick_id=p.id
    LEFT JOIN delivery_wishes w ON w.order_id=d.id LEFT JOIN delivery_prefs f ON f.customer_id=cu.id
   WHERE d.company_id=$1 AND d.type='Auftrag'`;
const stepOf = o => (o.delivered_at ? 'zugestellt' : o.handed_at ? 'unterwegs' : o.dn_no ? 'bereit' : o.pick === 'gepackt' ? 'gepackt' : o.pick ? 'packen' : 'zuteilen');

// Offene Lieferungen ohne aktive Tour. Schon übergebene Ware zählt nur, wenn sie von einer Tour zurückkam.
const openOrders = async (c, co) => (await c.query(`${ORDER_SQL} AND d.status='in Arbeit' AND dn.delivered_at IS NULL
     AND EXISTS (SELECT 1 FROM document_lines l WHERE l.document_id=d.id AND l.article_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM tour_orders t WHERE t.order_id=d.id AND t.failed_at IS NULL)
     AND (dn.handed_at IS NULL OR EXISTS (SELECT 1 FROM tour_orders t WHERE t.order_id=d.id AND t.failed_at IS NOT NULL))
   ORDER BY d.date, d.no LIMIT 1000`, [co.id])).rows.map(o => ({ ...o, step: stepOf(o) }));

const TOUR_SQL = `SELECT t.*, t.day::text AS day, v.name AS vehicle, v.plate, v.max_packages FROM tours t LEFT JOIN vehicles v ON v.id=t.vehicle_id`;
async function tourOf(c, co, id, forUpdate = false) {
  const t = isUuid(id) && (await c.query(`${TOUR_SQL} WHERE t.id=$1 AND t.company_id=$2${forUpdate ? ' FOR UPDATE OF t' : ''}`, [id, co.id])).rows[0];
  if (!t) throw new UserError('Tour nicht gefunden.', 404);
  return t;
}
const rowsOf = async (c, co, tourIds) => (await c.query(
  `SELECT o.*, t.tour_id, t.pos, t.arrive_min, t.km, t.failed_at, t.failed_note FROM (${ORDER_SQL}) o JOIN tour_orders t ON t.order_id=o.id WHERE t.tour_id = ANY($2::uuid[]) AND o.status<>'storniert' ORDER BY t.pos, o.no`,
  [co.id, tourIds])).rows.map(o => ({ ...o, step: stepOf(o) }));

// Aufträge zu Halten zusammenfassen: gleicher Kunde, gleiche Position
function stopsOf(rows) {
  const out = [];
  for (const o of rows) {
    const last = out[out.length - 1];
    if (last && last.pos === o.pos && last.customer_id === o.customer_id) last.orders.push(o);
    else out.push({ pos: o.pos, customer_id: o.customer_id, orders: [o] });
  }
  return out;
}
const haltOf = (id, orders) => {
  const o = orders[0], p = geo.locate(o);
  return { id, at: p.problem ? null : p, by: p.by, problem: p.problem, packages: orders.reduce((n, x) => n + x.packages, 0), unload: o.unload_min, from: o.from_min, to: o.to_min, orders };
};

// Zeiten und Kilometer einer Tour in der gespeicherten Reihenfolge neu rechnen. Erledigte Halte einer laufenden Tour bleiben stehen.
async function recalc(c, co, tourId, { start = null } = {}) {
  const t = await tourOf(c, co, tourId), set = await settings(c, co), depot = depotOf(co);
  const stops = stopsOf((await rowsOf(c, co, [t.id])).filter(o => !o.failed_at));
  const r = P.run(stops.map((s, i) => haltOf(String(i), s.orders)), { cap: t.max_packages }, { depot, start: start ?? (t.started_at ? t.start_min : set.start_min), end: Math.max(set.end_min, (start ?? 0) + 1), fixedStart: start != null || !!t.started_at });
  for (const [i, s] of stops.entries()) {
    await c.query('UPDATE tour_orders SET pos=$3, arrive_min=$4, km=$5 WHERE tour_id=$1 AND order_id = ANY($2::uuid[])', [t.id, s.orders.map(o => o.id), i + 1, Math.round(r.stops[i].arrive), Math.round(r.stops[i].km)]);
  }
  await c.query('UPDATE tours SET start_min=$2, end_min=$3, km=$4, drive_min=$5, break_min=$6 WHERE id=$1', [t.id, r.start, Math.round(r.back), Math.round(r.km), Math.round(r.drive), r.pause]);
  return stops.length;
}

// Hinweise zu einer Tour, z. B. nach dem Verschieben von Hand
function warnings(t, stops, set, away) {
  const w = [], live = stops.filter(s => !s.orders.every(o => o.failed_at || o.delivered_at));
  const load = stops.flatMap(s => s.orders).filter(o => !o.failed_at).reduce((n, o) => n + o.packages, 0);
  if (t.max_packages && load > t.max_packages) w.push(`Zu voll: ${load} Packstücke, im Fahrzeug ist Platz für ${t.max_packages}`);
  if (t.started_at) return w;
  if (t.end_min > set.end_min) w.push(`Rückkehr erst gegen ${hm(t.end_min)} Uhr`);
  if (t.drive_min > P.RULE.maxDrive) w.push('Mehr als 9 Stunden Fahrzeit');
  else if (t.end_min - t.start_min - t.break_min > P.RULE.maxWork) w.push('Mehr als 10 Stunden unterwegs');
  if (t.driver_id && away.has(t.driver_id)) w.push(`${t.driver_name} ist an dem Tag nicht verfügbar`);
  for (const s of live) {
    const o = s.orders[0];
    if (o.to_min != null && s.arrive_min > o.to_min) w.push(`${o.customer}: Ankunft gegen ${hm(s.arrive_min)}, Annahme nur bis ${hm(o.to_min)}`);
    if (o.closed_days.includes(weekday(t.day))) w.push(`${o.customer} nimmt an diesem Wochentag nichts an`);
    if (geo.locate(o).problem) w.push(`${o.customer}: ${geo.locate(o).problem}, Fahrzeit geschätzt`);
  }
  const soon = stops.flatMap(s => s.orders).filter(o => !o.failed_at && o.deliver_on && o.deliver_on > t.day);
  for (const o of soon) w.push(`${o.no} ist erst ab ${fmtDay(o.deliver_on)} gewünscht`);
  return w;
}

function shape(t, rows, set, away) {
  const stops = stopsOf(rows.filter(o => !o.failed_at)).map(s => {
    const o = s.orders[0], p = geo.locate(o);
    return { pos: s.pos, customer_id: s.customer_id, customer: o.customer, street: o.street, zip: o.zip, city: o.city, phone: o.phone, arrive_min: o.arrive_min, km: o.km, from_min: o.from_min, to_min: o.to_min, unload_min: o.unload_min, closed_days: o.closed_days,
      lat: p.lat ?? null, lng: p.lng ?? null, rough: p.by !== 'plz', done: s.orders.every(x => x.delivered_at),
      orders: s.orders };
  });
  const orders = stops.flatMap(s => s.orders), done = orders.length > 0 && orders.every(o => o.delivered_at);
  const out = o => !!o.handed_at && o.dn_tour === t.no; // auf dieser Tour übergeben, auch einzeln
  const state = done ? 'fertig' : t.started_at || (orders.length && orders.every(o => o.delivered_at || out(o))) ? 'unterwegs' : t.status;
  const pub = o => ({ id: o.id, no: o.no, packages: o.packages, step: o.step, dn_no: o.dn_no, ship_hint: o.ship_hint, delivered_at: o.delivered_at, deliver_on: o.deliver_on, handed: !!o.handed_at, out: out(o) });
  return { id: t.id, no: t.no, day: t.day, state, vehicle_id: t.vehicle_id, vehicle: t.vehicle || 'Fahrzeug entfernt', plate: t.plate || '', max_packages: t.max_packages, driver_id: t.driver_id, driver: t.driver_name, start_min: t.start_min, end_min: t.end_min,
    km: t.km, drive_min: t.drive_min, break_min: t.break_min, started_at: t.started_at, packages: orders.reduce((n, o) => n + o.packages, 0), warnings: warnings(t, stops, set, away),
    stops: stops.map(s => ({ ...s, orders: s.orders.map(pub) })),
    failed: rows.filter(o => o.failed_at).map(o => ({ id: o.id, no: o.no, customer: o.customer, note: o.failed_note, failed_at: o.failed_at })) };
}

async function overview(c, co, dayIn) {
  const day = dayIn ? dayOf(dayIn) : nextWorkday(today()), set = await settings(c, co), away = await awayOn(c, co, day), depot = geo.locate(co);
  const tours = (await c.query(`${TOUR_SQL} WHERE t.company_id=$1 AND t.day=$2 ORDER BY t.no`, [co.id, day])).rows, rows = await rowsOf(c, co, tours.map(t => t.id));
  const [vehicles, drivers, open, late] = await Promise.all([
    c.query('SELECT id, name, plate, max_packages, driver_id, driver_name FROM vehicles WHERE company_id=$1 AND active ORDER BY created_at', [co.id]).then(r => r.rows),
    members(c, co), openOrders(c, co),
    // Touren von früher, auf denen noch etwas offen ist
    c.query(`SELECT DISTINCT t.id, t.no, t.day::text AS day FROM tours t JOIN tour_orders x ON x.tour_id=t.id AND x.failed_at IS NULL JOIN documents d ON d.id=x.order_id AND d.status<>'storniert'
              LEFT JOIN delivery_notes dn ON dn.order_id=x.order_id WHERE t.company_id=$1 AND t.day < $2 AND dn.delivered_at IS NULL ORDER BY 3, 2 LIMIT 50`, [co.id, today()]).then(r => r.rows),
  ]);
  return {
    day, today: today(), start_min: set.start_min, end_min: set.end_min,
    depot: depot.problem ? { problem: depot.problem } : { lat: depot.lat, lng: depot.lng, name: co.city || co.name },
    vehicles, drivers: drivers.map(d => ({ ...d, away: away.has(d.id) })), late,
    tours: tours.map(t => shape(t, rows.filter(r => r.tour_id === t.id), set, away)),
    open: open.map(o => { const p = geo.locate(o); return { id: o.id, no: o.no, date: o.date, customer_id: o.customer_id, customer: o.customer, zip: o.zip, city: o.city, packages: o.packages, step: o.step, deliver_on: o.deliver_on, from_min: o.from_min, to_min: o.to_min, unload_min: o.unload_min, closed_days: o.closed_days,
      problem: p.problem || '', lat: p.lat ?? null, lng: p.lng ?? null, later: !!o.deliver_on && o.deliver_on > day, returned: !!o.handed_at }; }),
  };
}

// ---------- Planen ----------
async function newTour(c, ctx, { day, vehicle_id, driver, start }) {
  const no = await ops.nextNo(c, ctx.company.id, 'TO');
  return (await c.query('INSERT INTO tours(company_id, no, day, vehicle_id, driver_id, driver_name, start_min, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
    [ctx.company.id, no, day, vehicle_id, driver.id, driver.name, start, ctx.user ? ctx.user.id : null])).rows[0];
}
async function plan(c, ctx, f) {
  const co = ctx.company, day = dayOf(f.day);
  if (day < today()) throw new UserError('Dieser Tag ist schon vorbei.');
  await lock(c, co);
  const old = await settings(c, co), start = minutes(f.start, 'Abfahrt', old.start_min), end = minutes(f.end, 'Zurück bis', old.end_min);
  if (end - start < 60) throw new UserError('Zwischen Abfahrt und Rückkehr muss mindestens eine Stunde liegen.');
  const depot = depotOf(co), list = Array.isArray(f.vehicles) ? f.vehicles : [];
  if (!list.length) throw new UserError('Bitte mindestens ein Fahrzeug auswählen.');
  const all = (await c.query('SELECT * FROM vehicles WHERE company_id=$1 AND active', [co.id])).rows, away = await awayOn(c, co, day);
  const busy = (await c.query(`SELECT vehicle_id, driver_id, driver_name FROM tours WHERE company_id=$1 AND day=$2 AND (status<>'entwurf' OR started_at IS NOT NULL)`, [co.id, day])).rows;
  const wagen = [], names = new Set(busy.map(b => b.driver_name.toLowerCase()).filter(Boolean));
  for (const x of list) {
    const v = all.find(a => a.id === x.id);
    if (!v || wagen.some(w => w.id === v.id)) throw new UserError('Ein Fahrzeug wurde nicht gefunden. Bitte neu laden.', 409);
    if (busy.some(b => b.vehicle_id === v.id)) throw new UserError(`${v.name} hat an diesem Tag schon eine freigegebene Tour.`, 409);
    const driver = await driverOf(c, co, x.driver);
    if (driver.id && away.has(driver.id)) throw new UserError(`${driver.name} ist an dem Tag nicht verfügbar. Bitte einen anderen Fahrer wählen.`, 409);
    if (driver.name && names.has(driver.name.toLowerCase())) throw new UserError(`${driver.name} ist an diesem Tag schon für ein anderes Fahrzeug eingeteilt.`, 409);
    if (driver.name) names.add(driver.name.toLowerCase());
    wagen.push({ id: v.id, cap: v.max_packages, driver });
  }
  // Nur Entwürfe werden ersetzt, freigegebene Touren bleiben unberührt
  await c.query(`DELETE FROM tours WHERE company_id=$1 AND day=$2 AND status='entwurf' AND started_at IS NULL`, [co.id, day]);
  await c.query('INSERT INTO tour_settings(company_id, start_min, end_min) VALUES ($1,$2,$3) ON CONFLICT (company_id) DO UPDATE SET start_min=$2, end_min=$3', [co.id, start, end]);

  const unplanned = [], groups = new Map();
  for (const o of await openOrders(c, co)) {
    if (o.deliver_on && o.deliver_on > day) continue; // Wunschtermin liegt später
    const p = geo.locate(o);
    if (p.problem) { unplanned.push({ order_id: o.id, reason: p.problem }); continue; }
    if (o.closed_days.includes(weekday(day))) { unplanned.push({ order_id: o.id, reason: 'Der Kunde nimmt an diesem Wochentag nichts an' }); continue; }
    groups.set(o.customer_id, [...(groups.get(o.customer_id) || []), o]);
  }
  // Je Kunde ein Halt. Passt alles zusammen in kein Fahrzeug, wird nach Aufträgen geteilt.
  const cap = wagen.some(w => w.cap == null) ? Infinity : Math.max(...wagen.map(w => w.cap)), halte = [];
  for (const orders of groups.values()) {
    let part = [];
    const push_ = () => { if (part.length) halte.push(haltOf(part[0].id, part)); part = []; };
    for (const o of orders) { if (part.length && part.reduce((n, x) => n + x.packages, 0) + o.packages > cap) push_(); part.push(o); }
    push_();
  }
  if (halte.length > MAX_STOPS) throw new UserError(`Es sind ${halte.length} Kunden offen, geplant werden höchstens ${MAX_STOPS} an einem Tag. Bitte bei einem Teil einen späteren Wunschtermin eintragen.`);
  const r = halte.length ? P.plan({ depot, halte, wagen, start, end }) : { tours: [], open: [] };
  for (const x of r.open) for (const o of halte.find(h => h.id === x.id).orders) unplanned.push({ order_id: o.id, reason: x.reason });
  let n = 0;
  for (const t of r.tours) {
    const w = wagen.find(x => x.id === t.wagen), row = await newTour(c, ctx, { day, vehicle_id: w.id, driver: w.driver, start: t.start });
    for (const [i, s] of t.route.entries()) for (const o of s.orders) {
      await c.query('INSERT INTO tour_orders(tour_id, order_id, company_id, pos) VALUES ($1,$2,$3,$4)', [row.id, o.id, co.id, i + 1]); n++;
    }
    await recalc(c, co, row.id);
  }
  const stops = r.tours.reduce((a, t) => a + t.route.length, 0);
  await audit(c, ctx, `Touren für ${fmtDay(day)} geplant: ${r.tours.length} Touren, ${n} Aufträge, ${unplanned.length} nicht eingeplant`);
  const msg = !n ? (unplanned.length ? 'Kein offener Auftrag konnte eingeplant werden. Die Gründe stehen bei den Aufträgen.' : 'Für diesen Tag gibt es nichts auszuliefern.')
    : `${r.tours.length === 1 ? 'Eine Tour' : r.tours.length + ' Touren'} mit ${stops === 1 ? 'einem Halt' : stops + ' Halten'} geplant.${unplanned.length ? ` ${unplanned.length === 1 ? 'Ein Auftrag passt' : unplanned.length + ' Aufträge passen'} nicht, der Grund steht dabei.` : ''}`;
  return { message: msg, unplanned, tours: r.tours.length, orders: n };
}

// ---------- Von Hand ändern ----------
const notStarted = t => { if (t.started_at) throw new UserError(`${t.no} ist schon unterwegs und lässt sich nicht mehr ändern.`, 409); };
const changed = async (c, ctx, t) => {
  if (t.status === 'freigegeben' && t.driver_id) await push.notify(c, ctx.company.id, { title: 'Deine Tour wurde geändert', body: `${t.no} am ${fmtDay(t.day)}`, url: `/app/#tour/${t.id}`, tag: 'tour', userIds: [t.driver_id], exceptUserId: ctx.user ? ctx.user.id : null });
};
async function renumber(c, co, tourId, stops) {
  for (const [i, s] of stops.entries()) await c.query('UPDATE tour_orders SET pos=$3 WHERE tour_id=$1 AND order_id = ANY($2::uuid[])', [tourId, s.map(o => o.id), i + 1]);
  await recalc(c, co, tourId);
}
const activeStops = async (c, co, id) => stopsOf((await rowsOf(c, co, [id])).filter(o => !o.failed_at)).map(s => s.orders);

// Auftrag auf eine Tour setzen, verschieben oder herunternehmen (tour_id leer). before = Platz in der Reihenfolge ab 1, leer = günstigste Stelle
async function move(c, ctx, orderId, f) {
  const co = ctx.company;
  if (!isUuid(orderId)) throw new UserError('Auftrag nicht gefunden.', 404);
  await lock(c, co);
  const o = (await c.query(`${ORDER_SQL} AND d.id=$2`, [co.id, orderId])).rows[0];
  if (!o) throw new UserError('Auftrag nicht gefunden.', 404);
  if (o.status !== 'in Arbeit' || o.delivered_at) throw new UserError(`${o.no} ist schon erledigt.`, 409);
  const at = (await c.query('SELECT tour_id FROM tour_orders WHERE order_id=$1 AND failed_at IS NULL', [o.id])).rows[0];
  const from = at && await tourOf(c, co, at.tour_id, true), to = f.tour_id ? await tourOf(c, co, f.tour_id, true) : null;
  if (from) notStarted(from);
  if (to) notStarted(to);
  if (!from && !to) return { repeated: true, message: `${o.no} steht auf keiner Tour.` };
  if (o.handed_at && !(await c.query('SELECT 1 FROM tour_orders WHERE order_id=$1 AND failed_at IS NOT NULL', [o.id])).rows.length) throw new UserError(`${o.no} ist schon mit ${o.dn_driver} unterwegs.`, 409);
  if (to && (await c.query('SELECT 1 FROM tour_orders WHERE tour_id=$1 AND order_id=$2 AND failed_at IS NOT NULL', [to.id, o.id])).rows.length) throw new UserError(`${o.no} wurde auf dieser Tour schon einmal nicht zugestellt. Bitte eine andere Tour wählen.`, 409);
  await c.query('DELETE FROM tour_orders WHERE order_id=$1 AND failed_at IS NULL', [o.id]);
  if (to) {
    const stops = await activeStops(c, co, to.id), same = stops.findIndex(s => s[0].customer_id === o.customer_id);
    await c.query('INSERT INTO tour_orders(tour_id, order_id, company_id, pos) VALUES ($1,$2,$3,0)', [to.id, o.id, co.id]);
    let i;
    if (f.before) i = Math.min(stops.length, whole(f.before, 'Platz', 1, 1000) - 1);
    else if (same >= 0) i = -1;
    else { // günstigste Stelle
      const depot = depotOf(co), set = await settings(c, co), h = haltOf('neu', [o]), hs = stops.map((s, k) => haltOf(String(k), s));
      const score = k => { const r = P.run([...hs.slice(0, k), h, ...hs.slice(k)], { cap: null }, { depot, start: set.start_min, end: set.end_min }); return r.drive + r.late * 50; };
      i = 0; let b = score(0); for (let k = 1; k <= hs.length; k++) { const x = score(k); if (x < b) { b = x; i = k; } }
    }
    if (i < 0) stops[same].push(o); else stops.splice(i, 0, [o]);
    await renumber(c, co, to.id, stops);
    await changed(c, ctx, to);
  }
  if (from && (!to || from.id !== to.id)) {
    if (!(await activeStops(c, co, from.id)).length && from.status === 'entwurf') await c.query('DELETE FROM tours WHERE id=$1', [from.id]);
    else { await recalc(c, co, from.id); await changed(c, ctx, from); }
  }
  await audit(c, ctx, to ? `${o.no} auf Tour ${to.no} gesetzt` : `${o.no} von Tour ${from.no} genommen`);
  return { message: to ? `${o.no} steht jetzt auf ${to.no}. Die Zeiten sind neu berechnet.` : `${o.no} ist wieder offen.` };
}
// Ganzen Halt nach oben oder unten schieben
async function shift(c, ctx, id, f) {
  const co = ctx.company; await lock(c, co);
  const t = await tourOf(c, co, id, true); notStarted(t);
  const stops = await activeStops(c, co, t.id), i = whole(f.pos, 'Halt', 1, 1000) - 1, j = i + (Number(f.by) < 0 ? -1 : 1);
  if (!stops[i] || !stops[j]) return { repeated: true, message: 'Weiter geht es nicht.' };
  [stops[i], stops[j]] = [stops[j], stops[i]];
  await renumber(c, co, t.id, stops); await changed(c, ctx, t);
  return { message: 'Reihenfolge geändert, Zeiten neu berechnet.' };
}
async function reorder(c, ctx, id) {
  const co = ctx.company; await lock(c, co);
  const t = await tourOf(c, co, id, true), set = await settings(c, co); notStarted(t);
  const hs = (await activeStops(c, co, t.id)).map((s, k) => haltOf(String(k), s));
  await renumber(c, co, t.id, P.optimize(hs, { cap: t.max_packages }, { depot: depotOf(co), start: set.start_min, end: set.end_min }).map(h => h.orders));
  await changed(c, ctx, t);
  return { message: `${t.no}: Die Reihenfolge ist neu berechnet.` };
}
async function setDriver(c, ctx, id, f) {
  const co = ctx.company; await lock(c, co);
  const t = await tourOf(c, co, id, true); notStarted(t);
  const d = await driverOf(c, co, f.driver);
  if (!d.name) throw new UserError('Bitte einen Fahrer eingeben.');
  if (d.id && (await awayOn(c, co, t.day)).has(d.id)) throw new UserError(`${d.name} ist an dem Tag nicht verfügbar. Bitte einen anderen Fahrer wählen.`, 409);
  const other = (await c.query('SELECT no FROM tours WHERE company_id=$1 AND day=$2 AND id<>$3 AND lower(driver_name)=lower($4) LIMIT 1', [co.id, t.day, t.id, d.name])).rows[0];
  if (other) throw new UserError(`${d.name} fährt an diesem Tag schon ${other.no}.`, 409);
  await c.query('UPDATE tours SET driver_id=$2, driver_name=$3 WHERE id=$1', [t.id, d.id, d.name]);
  if (t.status === 'freigegeben' && t.driver_id !== d.id) {
    await changed(c, ctx, t);
    if (d.id) await push.notify(c, co.id, { title: 'Neue Tour für dich', body: `${t.no} am ${fmtDay(t.day)}`, url: `/app/#tour/${t.id}`, tag: 'tour', userIds: [d.id] });
  }
  await audit(c, ctx, `Tour ${t.no}: Fahrer ${d.name}`);
  return { message: `${d.name} fährt ${t.no}.${d.id ? '' : ' Ohne eigenen Zugang sieht die Person die Tour nicht in der Handy-App.'}` };
}
const notOut = async (c, co, t) => { if ((await rowsOf(c, co, [t.id])).some(o => !o.failed_at && o.handed_at && o.dn_tour === t.no)) throw new UserError(`Für ${t.no} wurde schon Ware an den Fahrer übergeben.`, 409); };
async function release(c, ctx, id, on = true) {
  const co = ctx.company; await lock(c, co);
  const t = await tourOf(c, co, id, true); notStarted(t);
  if ((t.status === 'freigegeben') === on) return { repeated: true, message: on ? `${t.no} ist schon freigegeben.` : `${t.no} ist noch ein Entwurf.` };
  const stops = await activeStops(c, co, t.id);
  if (!on) await notOut(c, co, t);
  if (on) {
    if (!t.driver_name) throw new UserError('Bitte zuerst einen Fahrer eintragen.');
    if (!stops.length) throw new UserError('Auf dieser Tour ist kein Auftrag.');
  }
  await c.query('UPDATE tours SET status=$2 WHERE id=$1', [t.id, on ? 'freigegeben' : 'entwurf']);
  if (t.driver_id) await push.notify(c, co.id, on ? { title: 'Neue Tour für dich', body: `${t.no} am ${fmtDay(t.day)}, Abfahrt ${hm(t.start_min)} Uhr, ${stops.length === 1 ? 'ein Halt' : stops.length + ' Halte'}`, url: `/app/#tour/${t.id}`, tag: 'tour', userIds: [t.driver_id] }
    : { title: 'Tour zurückgezogen', body: `${t.no} am ${fmtDay(t.day)} wird noch einmal geplant`, url: '/app/#start', tag: 'tour', userIds: [t.driver_id] });
  await audit(c, ctx, `Tour ${t.no} ${on ? 'freigegeben' : 'zurückgezogen'}`);
  if (on) await log(c, ctx, null, `Tour ${t.no} für ${fmtDay(t.day)} freigegeben: ${t.driver_name}, ${stops.length === 1 ? 'ein Halt' : stops.length + ' Halte'}`, true);
  return { message: on ? `${t.no} ist freigegeben.${t.driver_id ? ` ${t.driver_name} sieht sie jetzt in der Handy-App.` : ' Bitte das Tourenblatt ausdrucken, der Fahrer hat keinen eigenen Zugang.'}` : `${t.no} ist wieder ein Entwurf.` };
}
async function remove(c, ctx, id) {
  await lock(c, ctx.company);
  const t = await tourOf(c, ctx.company, id, true); notStarted(t); await notOut(c, ctx.company, t);
  if ((await c.query('SELECT 1 FROM tour_orders WHERE tour_id=$1 AND failed_at IS NOT NULL', [t.id])).rows.length) throw new UserError('Diese Tour wurde schon gefahren und bleibt erhalten.', 409);
  if (t.status === 'freigegeben' && t.driver_id) await push.notify(c, ctx.company.id, { title: 'Tour gestrichen', body: `${t.no} am ${fmtDay(t.day)}`, url: '/app/#start', tag: 'tour', userIds: [t.driver_id] });
  await c.query('DELETE FROM tours WHERE id=$1', [t.id]);
  await audit(c, ctx, `Tour ${t.no} gelöscht`);
  return { message: `${t.no} ist gelöscht. Die Aufträge sind wieder offen.` };
}
async function saveVehicle(c, ctx, id, f) {
  const co = ctx.company;
  if (id && f.remove) {
    const r = isUuid(id) && await c.query('UPDATE vehicles SET active=false WHERE id=$1 AND company_id=$2 AND active RETURNING name', [id, co.id]);
    if (!r || !r.rowCount) throw new UserError('Fahrzeug nicht gefunden.', 404);
    await audit(c, ctx, `Fahrzeug ${r.rows[0].name} entfernt`);
    return { message: `${r.rows[0].name} wird nicht mehr eingeplant.` };
  }
  const name = str(f.name, 60), plate = str(f.plate, 20).toUpperCase(), cap = f.max_packages === '' || f.max_packages == null ? null : whole(f.max_packages, 'Platz für Packstücke', 1, 10000), d = await driverOf(c, co, f.driver);
  if (!name) throw new UserError('Bitte einen Namen für das Fahrzeug eingeben.');
  if ((await c.query(`SELECT 1 FROM vehicles WHERE company_id=$1 AND active AND lower(name)=lower($2) AND ($3::uuid IS NULL OR id<>$3)`, [co.id, name, id && isUuid(id) ? id : null])).rows.length) throw new UserError(`Ein Fahrzeug „${name}“ gibt es schon.`, 409);
  if (id) {
    const r = isUuid(id) && await c.query('UPDATE vehicles SET name=$3, plate=$4, max_packages=$5, driver_id=$6, driver_name=$7 WHERE id=$1 AND company_id=$2', [id, co.id, name, plate, cap, d.id, d.name]);
    if (!r || !r.rowCount) throw new UserError('Fahrzeug nicht gefunden.', 404);
  } else await c.query('INSERT INTO vehicles(company_id, name, plate, max_packages, driver_id, driver_name) VALUES ($1,$2,$3,$4,$5,$6)', [co.id, name, plate, cap, d.id, d.name]);
  await audit(c, ctx, `Fahrzeug ${name} ${id ? 'geändert' : 'angelegt'}`);
  return { message: `${name} ist gespeichert.` };
}
async function savePrefs(c, ctx, id, f) {
  if (!isUuid(id)) throw new UserError('Kunde nicht gefunden.', 404);
  const cu = await ops.getCustomer(c, ctx.company.id, id), from = minutes(f.from, 'Annahme ab'), to = minutes(f.to, 'Annahme bis');
  if (from != null && to != null && from >= to) throw new UserError('Das Ende der Annahmezeit muss nach dem Beginn liegen.');
  const closed = [...new Set((Array.isArray(f.closed_days) ? f.closed_days : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (closed.length === 7) throw new UserError('Mindestens an einem Wochentag muss der Kunde Ware annehmen.');
  await c.query(`INSERT INTO delivery_prefs(customer_id, company_id, from_min, to_min, unload_min, closed_days) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (customer_id) DO UPDATE SET from_min=$3, to_min=$4, unload_min=$5, closed_days=$6`, [cu.id, ctx.company.id, from, to, whole(f.unload || 15, 'Dauer', 1, 240), closed]);
  // Offene Touren mit diesem Kunden bekommen sofort neue Zeiten
  for (const t of (await c.query('SELECT DISTINCT t.id FROM tours t JOIN tour_orders x ON x.tour_id=t.id JOIN documents d ON d.id=x.order_id WHERE d.customer_id=$1 AND t.started_at IS NULL AND t.day >= $2', [cu.id, today()])).rows) await recalc(c, ctx.company, t.id);
  await audit(c, ctx, `Lieferzeiten zu ${cu.no} gespeichert`);
  return { message: `Lieferzeiten für ${cu.name} gespeichert.` };
}
async function saveWish(c, ctx, id, f) {
  const d = await ops.getDoc(c, ctx.company.id, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000');
  if (d.type !== 'Auftrag') throw new UserError('Das ist kein Auftrag.');
  if (!f.deliver_on) await c.query('DELETE FROM delivery_wishes WHERE order_id=$1', [d.id]);
  else await c.query('INSERT INTO delivery_wishes(order_id, company_id, deliver_on) VALUES ($1,$2,$3) ON CONFLICT (order_id) DO UPDATE SET deliver_on=$3', [d.id, ctx.company.id, dayOf(f.deliver_on)]);
  await audit(c, ctx, `Wunschtermin zu ${d.no}: ${f.deliver_on ? fmtDay(f.deliver_on) : 'keiner'}`);
  return { message: f.deliver_on ? `${d.no} wird frühestens am ${fmtDay(f.deliver_on)} eingeplant.` : `${d.no} hat keinen Wunschtermin mehr.` };
}

// ---------- Fahren ----------
// Beladen und losfahren: übergibt alle geladenen Lieferscheine an den Fahrer. Was nicht geladen wurde, geht zurück in die Planung.
async function start(c, ctx, id, { orders, staff_id, at = new Date(), each = async () => {} }) {
  const co = ctx.company; await lock(c, co);
  const t = await tourOf(c, co, id, true);
  if (t.started_at) return { repeated: true, message: `${t.no} ist schon unterwegs.` };
  if (t.status !== 'freigegeben') throw new UserError(`${t.no} ist nicht freigegeben. Bitte im Büro nachfragen.`, 409);
  if (t.day > today(at)) throw new UserError(`${t.no} ist erst für den ${fmtDay(t.day)} geplant.`, 409);
  const rows = (await rowsOf(c, co, [t.id])).filter(o => !o.failed_at), want = new Map((Array.isArray(orders) ? orders : []).map(o => [o.id, Number(o.packages)]));
  if (!want.size) throw new UserError('Es ist noch nichts geladen.');
  for (const oid of want.keys()) if (!rows.some(o => o.id === oid)) throw new UserError('Die Tour wurde inzwischen geändert. Bitte neu laden und noch einmal prüfen.', 409);
  let n = 0;
  for (const o of rows) {
    if (o.delivered_at || (o.handed_at && o.dn_tour === t.no)) continue; // schon einzeln übergeben oder zugestellt
    if (!want.has(o.id)) { await c.query('DELETE FROM tour_orders WHERE tour_id=$1 AND order_id=$2', [t.id, o.id]); continue; }
    if (!o.dn_id) throw new UserError(`${o.no} hat noch keinen Lieferschein und kann nicht mitfahren.`, 409);
    const dn = { id: o.dn_id, no: o.dn_no };
    if (o.handed_at) { // zweiter Versuch: Ware ist schon ausgebucht, nur Fahrer und Tour ändern sich
      if (want.get(o.id) !== o.packages) throw new UserError(`Bitte die Packstücke zu ${o.no} noch einmal zählen: ${o.packages} laut Lieferschein.`, 409);
      await c.query('UPDATE delivery_notes SET driver=$2, tour=$3, carrier=$4 WHERE id=$1', [dn.id, t.driver_name, t.no, '']);
    } else {
      await L.handOver(c, ctx, dn.id, { staff_id, driver: t.driver_name, carrier: '', tour: t.no, packages: want.get(o.id) });
      await each(dn, o);
    }
    n++;
  }
  await c.query('UPDATE tours SET started_at=$2 WHERE id=$1', [t.id, at]);
  await recalc(c, co, t.id, { start: nowMin(at) });
  const left = rows.filter(o => !o.delivered_at && !(o.handed_at && o.dn_tour === t.no)).length - n;
  await audit(c, ctx, `Tour ${t.no} gestartet mit ${n} Lieferungen${left ? `, ${left} nicht geladen` : ''}`);
  if (left) await push.notify(c, co.id, { title: 'Nicht alles geladen', body: `${t.no}: ${left === 1 ? 'ein Auftrag' : left + ' Aufträge'} wieder offen`, url: '/app/#start', tag: 'tour-buero', userIds: await owners(c, co), exceptUserId: ctx.user ? ctx.user.id : null });
  return { message: `Gute Fahrt! ${n === 1 ? 'Eine Lieferung ist' : n + ' Lieferungen sind'} geladen.${left ? ` ${left === 1 ? 'Ein Auftrag ist' : left + ' Aufträge sind'} wieder in der Planung.` : ''}` };
}
const owners = async (c, co) => (await c.query(`SELECT user_id FROM memberships WHERE company_id=$1 AND role='owner'`, [co.id])).rows.map(r => r.user_id);

async function fail(c, ctx, orderId, note, at = new Date(), driverId = null) {
  const co = ctx.company; await lock(c, co);
  const x = isUuid(orderId) && (await c.query(`SELECT x.*, t.no, t.driver_id, d.no AS order_no, dn.handed_at, dn.delivered_at FROM tour_orders x JOIN tours t ON t.id=x.tour_id JOIN documents d ON d.id=x.order_id LEFT JOIN delivery_notes dn ON dn.order_id=x.order_id
     WHERE x.order_id=$1 AND x.company_id=$2 AND x.failed_at IS NULL`, [orderId, co.id])).rows[0];
  if (!x || (driverId && x.driver_id !== driverId)) throw new UserError('Dieser Auftrag steht auf keiner Tour von dir.', 404);
  if (x.delivered_at) throw new UserError(`${x.order_no} ist schon zugestellt.`, 409);
  if (!x.handed_at) throw new UserError(`${x.order_no} ist noch gar nicht unterwegs.`, 409);
  const why = str(note, 200);
  if (!why) throw new UserError('Bitte den Grund angeben.');
  await c.query('UPDATE tour_orders SET failed_at=$3, failed_note=$4 WHERE tour_id=$1 AND order_id=$2', [x.tour_id, x.order_id, at, why]);
  await audit(c, ctx, `${x.order_no} auf Tour ${x.no} nicht zugestellt`);
  await log(c, ctx, null, `${x.order_no} konnte auf Tour ${x.no} nicht zugestellt werden und ist wieder in der Planung`, true);
  await push.notify(c, co.id, { title: 'Nicht zugestellt', body: `${x.order_no}, Tour ${x.no}`, url: `/app/#auftrag/${x.order_id}`, tag: 'nicht-zugestellt', userIds: await owners(c, co), exceptUserId: ctx.user ? ctx.user.id : null });
  return { message: `${x.order_no} kommt zurück ins Lager und wird neu eingeplant.` };
}

// Freigegebene Touren eines Fahrers für die Handy-App: laufende, heutige und kommende
async function forDriver(c, co, userId) {
  const rows = (await c.query(`${TOUR_SQL} WHERE t.company_id=$1 AND t.driver_id=$2 AND t.status='freigegeben' AND t.day BETWEEN $3::date - 14 AND $3::date + 14 ORDER BY t.day, t.no`, [co.id, userId, today()])).rows;
  if (!rows.length) return [];
  const all = await rowsOf(c, co, rows.map(t => t.id)), set = await settings(c, co);
  return rows.map(t => shape(t, all.filter(r => r.tour_id === t.id), set, new Set()))
    .filter(t => t.stops.length || t.day >= today()).filter(t => t.day >= today() || t.state !== 'fertig')
    .map(({ warnings: _w, max_packages: _m, ...t }) => t);
}
// Freigegebene Tour eines Auftrags, zum Vorbelegen der Übergabe
const ofOrders = async (c, co, orderId = null) => (await c.query(`SELECT x.order_id, t.id, t.no, t.day::text AS day, t.driver_name AS driver, t.driver_id, t.status, t.started_at FROM tour_orders x JOIN tours t ON t.id=x.tour_id
   WHERE x.company_id=$1 AND x.failed_at IS NULL AND t.status='freigegeben' AND ($2::uuid IS NULL OR x.order_id=$2)`, [co.id, orderId])).rows;
// Stornierter Auftrag: von der Tour nehmen und Zeiten anpassen
async function dropOrder(c, co, orderId) {
  const r = await c.query('DELETE FROM tour_orders x USING tours t WHERE x.order_id=$1 AND t.id=x.tour_id AND t.company_id=$2 AND t.started_at IS NULL AND x.failed_at IS NULL RETURNING t.id, t.status', [orderId, co.id]);
  for (const t of r.rows) {
    if (t.status === 'entwurf' && !(await activeStops(c, co, t.id)).length) await c.query('DELETE FROM tours WHERE id=$1', [t.id]);
    else if (!geo.locate(co).problem) await recalc(c, co, t.id);
  }
}

// ---------- Automatik ----------
const nextWorkday = day => { let d = addDays(day, 1); while ([0, 6].includes(weekday(d))) d = addDays(d, 1); return d; };
// Ab 16 Uhr die Touren für den nächsten Werktag vorschlagen. Freigeben muss sie immer ein Mensch.
async function autoPlan(c, ctx, now = new Date()) {
  const co = ctx.company;
  if (nowMin(now) < 16 * 60 || [0, 6].includes(weekday(today(now))) || !await ops.flowOn(c, co.id, FLOW) || geo.locate(co).problem) return 0;
  const day = nextWorkday(today(now)), cars = (await c.query('SELECT * FROM vehicles WHERE company_id=$1 AND active ORDER BY created_at', [co.id])).rows;
  if (!cars.length) return 0;
  const seen = (await c.query('SELECT auto_day::text AS d FROM tour_settings WHERE company_id=$1', [co.id])).rows[0];
  if (seen && seen.d && seen.d >= day) return 0;
  await c.query('INSERT INTO tour_settings(company_id, auto_day) VALUES ($1,$2) ON CONFLICT (company_id) DO UPDATE SET auto_day=$2', [co.id, day]);
  if ((await c.query('SELECT 1 FROM tours WHERE company_id=$1 AND day=$2 LIMIT 1', [co.id, day])).rows.length) return 0;
  const away = await awayOn(c, co, day), names = new Set(), use = [];
  for (const v of cars) {
    const k = v.driver_name.toLowerCase(), free = v.driver_name && !names.has(k) && !(v.driver_id && away.has(v.driver_id));
    if (free) names.add(k);
    use.push({ id: v.id, driver: free ? v.driver_name : '' }); // ohne Fahrer bleibt die Tour ein Entwurf mit offener Stelle
  }
  const r = await plan(c, ctx, { day, vehicles: use });
  if (!r.orders) return 0;
  await log(c, ctx, FLOW, `Touren für ${fmtDay(day)} vorgeschlagen: ${r.tours === 1 ? 'eine Tour' : r.tours + ' Touren'}, ${r.orders} Aufträge${r.unplanned.length ? `, ${r.unplanned.length} nicht eingeplant` : ''}. Bitte prüfen und freigeben.`);
  await push.notify(c, co.id, { title: 'Touren prüfen und freigeben', body: `Vorschlag für ${fmtDay(day)}: ${r.tours === 1 ? 'eine Tour' : r.tours + ' Touren'}`, url: '/#touren', tag: 'tourvorschlag', userIds: await owners(c, co) });
  return 1;
}

// ---------- Tourenblatt ----------
async function page(db, co, id) {
  const { sheet, esc } = require('./render');
  const t = shape(await tourOf(db, co, id), await rowsOf(db, co, [id]), await settings(db, co), new Set());
  const lines = (await db.query(`SELECT l.document_id, l.qty, l.unit, a.sku, a.name FROM document_lines l JOIN articles a ON a.id=l.article_id WHERE l.document_id = ANY($1::uuid[]) ORDER BY l.pos`, [t.stops.flatMap(s => s.orders.map(o => o.id))])).rows;
  const goods = s => s.orders.flatMap(o => lines.filter(l => l.document_id === o.id).map(l => `${+l.qty} ${l.unit === 'Karton' && +l.qty !== 1 ? 'Kartons' : l.unit} ${l.name}`));
  const pk = s => s.orders.reduce((n, o) => n + o.packages, 0);
  return sheet(co, `Tourenblatt ${t.no}`, `
    <div class="tw"><table class="items"><thead><tr><th>Halt</th><th>Ankunft ca.</th><th>Kunde</th><th>Lieferschein</th><th class="r">Packstücke</th><th>Angenommen von</th></tr></thead>
    <tbody>${t.stops.map(s => `<tr><td><b>${s.pos}</b></td><td class="nw">${hm(s.arrive_min)}${s.from_min != null || s.to_min != null ? `<br><small>Annahme ${s.from_min != null ? 'ab ' + hm(s.from_min) : ''} ${s.to_min != null ? 'bis ' + hm(s.to_min) : ''}</small>` : ''}</td>
      <td><b>${esc(s.customer)}</b><br>${esc([s.street, [s.zip, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', '))}${s.phone ? `<br>Tel. ${esc(s.phone)}` : ''}${[...new Set(s.orders.map(o => o.ship_hint).filter(Boolean))].map(h => `<br>${esc(h)}`).join('')}</td>
      <td>${s.orders.map(o => esc(o.dn_no || o.no + ' (noch nicht gepackt)')).join('<br>')}</td><td class="r">${pk(s)}</td><td></td></tr>`).join('')}</tbody></table></div>
    <h3>Ladeliste</h3><p>Zuerst einladen, was zuletzt ausgeliefert wird.</p>
    <table class="items"><thead><tr><th>Laden</th><th>Halt</th><th>Kunde</th><th>Ware</th><th class="r">Packstücke</th></tr></thead>
    <tbody>${[...t.stops].reverse().map((s, i) => `<tr><td>${i + 1}</td><td>${s.pos}</td><td>${esc(s.customer)}</td><td>${goods(s).map(esc).join('<br>')}</td><td class="r">${pk(s)}</td></tr>`).join('')}</tbody>
    <tfoot><tr class="sum"><td colspan="4">Packstücke gesamt</td><td class="r">${t.packages}</td></tr></tfoot></table>
    <p>Kilometer und Zeiten sind Schätzwerte aus den Postleitzahlen, ohne Verkehr.</p>`,
  { back: '/#touren', meta: [['Tag', fmtDay(t.day)], ['Fahrzeug', esc([t.vehicle, t.plate].filter(Boolean).join(' · '))], ['Fahrer', esc(t.driver || '–')], ['Abfahrt', `${hm(t.start_min)} Uhr`], ['Zurück ca.', `${hm(t.end_min)} Uhr`], ['Strecke ca.', `${t.km} km`]] });
}

function mount(app, { db, wrap, requireAuth, requireCompany, ctxOf, pageCompany, stockTx }) {
  const guard = [requireAuth, requireCompany];
  const post = (path, fn, tx = (req, f) => db.tx(c => f(c, ctxOf(req)))) => app.post('/api/touren' + path, ...guard, wrap(async (req, res) => {
    res.json(await tx(req, (c, ctx) => fn(c, ctx, req.params.id, req.body || {})));
    push.flush().catch(e => console.error('[push]', e.message));
  }));
  app.get('/api/touren', ...guard, wrap(async (req, res) => res.json(await overview(db.pool, req.company, req.query.day))));
  app.get('/api/touren/customers/:id', ...guard, wrap(async (req, res) => {
    if (!isUuid(req.params.id)) throw new UserError('Kunde nicht gefunden.', 404);
    const cu = await ops.getCustomer(db.pool, req.company.id, req.params.id);
    const p = (await db.q('SELECT from_min, to_min, unload_min, closed_days FROM delivery_prefs WHERE customer_id=$1', [cu.id])).rows[0];
    res.json(p || { from_min: null, to_min: null, unload_min: 15, closed_days: [] });
  }));
  post('/plan', (c, ctx, _, b) => plan(c, ctx, b));
  post('/vehicles', (c, ctx, _, b) => saveVehicle(c, ctx, null, b));
  post('/vehicles/:id', saveVehicle);
  post('/orders/:id/move', move);
  post('/orders/:id/wish', saveWish);
  post('/orders/:id/failed', (c, ctx, id, b) => fail(c, ctx, id, b.note));
  post('/customers/:id', savePrefs);
  post('/tours/:id/shift', shift);
  post('/tours/:id/reorder', reorder);
  post('/tours/:id/driver', setDriver);
  post('/tours/:id/release', (c, ctx, id) => release(c, ctx, id, true));
  post('/tours/:id/unrelease', (c, ctx, id) => release(c, ctx, id, false));
  post('/tours/:id/delete', remove);
  post('/tours/:id/start', (c, ctx, id, b) => { if (!isUuid(b.staff_id)) throw new UserError('Bitte auswählen, wer die Ware übergibt.'); return start(c, ctx, id, { orders: b.orders, staff_id: b.staff_id }); }, stockTx); // Warenausgang: danach Nachbestellung prüfen
  app.get('/touren/:id', wrap(async (req, res) => {
    const co = await pageCompany(req, res);
    if (!co) return;
    const html = await page(db.pool, co, req.params.id).catch(e => { if (e instanceof UserError) return null; throw e; });
    if (!html) return res.status(404).send('Tour nicht gefunden.');
    res.type('html').send(html);
  }));
}

module.exports = { mount, overview, plan, move, start, fail, forDriver, ofOrders, dropOrder, autoPlan, today, nextWorkday, FLOW };
