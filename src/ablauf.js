'use strict';
// Warnung vor ablaufender Ware. Das System warnt nur: Ausgebucht wird Ware erst, wenn ein Mensch es bestätigt.
const ops = require('./ops');
const L = require('./lager');
const { UserError, str, audit, log } = ops;

const FLOW = 12;
const WARN_DAYS = 30;  // Vorwarnzeit, solange am Artikel nichts anderes steht
const URGENT_DAYS = 7;
const RANK = { bald: 1, dringend: 2, abgelaufen: 3 };

const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Am Tag des MHD ist die Ware noch gut, abgelaufen ist sie ab dem Tag danach (wie bei der Zuteilung)
const stageOf = (days, warn) => (days < 0 ? 'abgelaufen' : days > warn ? null : days <= URGENT_DAYS ? 'dringend' : 'bald');

// Chargen, vor denen gewarnt wird, kürzestes MHD zuerst. Vor dem Ablauf zählt nur freie Ware (der Rest ist schon für
// Kunden bestimmt); abgelaufene Ware zählt ganz, auch wenn sie reserviert oder schon gepackt ist.
async function lots(db, coId) {
  const rows = (await L.lots(db, coId)).filter(l => l.best_before && l.qty > 0);
  if (!rows.length) return [];
  const today = (await db.query(`SELECT (now() AT TIME ZONE 'Europe/Berlin')::date AS d`)).rows[0].d;
  const arts = new Map((await db.query('SELECT * FROM articles WHERE company_id=$1', [coId])).rows.map(a => [a.id, a]));
  const by = new Map();
  for (const l of rows) {
    const a = arts.get(l.article_id), bb = isoDay(l.best_before), key = [a.id, bb, l.batch].join('|');
    if (!by.has(key)) by.set(key, { article_id: a.id, sku: a.sku, name: a.name, unit: a.unit, per_unit: a.per_unit, base_unit: a.base_unit, batch: l.batch, best_before: bb,
      days: Math.round((l.best_before - today) / 864e5), warn: a.warn_days ?? WARN_DAYS, qty_base: 0, free_base: 0, places: [] });
    const x = by.get(key);
    x.qty_base += l.qty; x.free_base += l.free;
    x.places.push({ location_id: l.location_id, code: l.code, qty_base: l.qty, free_base: l.free });
  }
  return [...by.values()].map(({ warn, ...x }) => ({ ...x, stage: stageOf(x.days, warn) })).filter(x => x.stage && (x.stage === 'abgelaufen' || x.free_base > 0));
}
const alertsOf = async (db, coId) => new Map((await db.query(
  `SELECT e.*, to_char(e.best_before,'YYYY-MM-DD') AS bb, u.name AS seen_name FROM expiry_alerts e LEFT JOIN users u ON u.id=e.seen_by WHERE e.company_id=$1`, [coId])).rows
  .map(r => [[r.article_id, r.bb, r.batch].join('|'), r]));
const keyOf = x => [x.article_id, x.best_before, x.batch].join('|');

// Liste für die Oberfläche. Rechnet immer frisch; „Gesehen“ gilt nur für die Stufe, in der es geklickt wurde.
async function list(db, coId) {
  if (!await ops.flowOn(db, coId, FLOW)) return [];
  const alerts = await alertsOf(db, coId);
  return (await lots(db, coId)).map(x => {
    const r = alerts.get(keyOf(x)), seen = r && r.stage === x.stage && r.seen_at;
    return { ...x, seen_at: seen || null, seen_by: seen ? r.seen_name || '' : '' };
  });
}

const HEAD = { bald: 'Läuft bald ab', dringend: `Läuft in höchstens ${URGENT_DAYS} Tagen ab`, abgelaufen: 'Abgelaufen und gesperrt' };
const lotTxt = x => `${L.fmtQty(x, x.stage === 'abgelaufen' ? x.qty_base : x.free_base)} ${x.sku}${x.batch ? ` Charge ${x.batch}` : ''} (MHD ${ops.fmtD(x.best_before)})`;

// Stufen fortschreiben und neue Warnungen protokollieren. Läuft nach jeder Buchung und alle 10 Minuten; beliebig oft ausführbar.
async function check(c, ctx) {
  const coId = ctx.company.id;
  if (!await ops.flowOn(c, coId, FLOW)) return 0;
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('ablauf' || $1::text, 0))`, [coId]); // eine Prüfung je Firma zur selben Zeit
  const alerts = await alertsOf(c, coId), fresh = [];
  for (const x of await lots(c, coId)) {
    const r = alerts.get(keyOf(x));
    alerts.delete(keyOf(x));
    if (r && r.stage === x.stage) continue;
    if (r) await c.query('UPDATE expiry_alerts SET stage=$2, seen_by=NULL, seen_at=NULL WHERE id=$1', [r.id, x.stage]);
    else await c.query('INSERT INTO expiry_alerts(company_id, article_id, batch, best_before, stage) VALUES ($1,$2,$3,$4,$5)', [coId, x.article_id, x.batch, x.best_before, x.stage]);
    if (!r || RANK[x.stage] > RANK[r.stage]) fresh.push(x);
  }
  // Ware ist weg oder die Vorwarnzeit wurde verkürzt
  if (alerts.size) await c.query('DELETE FROM expiry_alerts WHERE id = ANY($1::uuid[])', [[...alerts.values()].map(r => r.id)]);
  for (const stage of ['abgelaufen', 'dringend', 'bald']) {
    const xs = fresh.filter(x => x.stage === stage);
    if (xs.length) await log(c, { ...ctx, user: null, label: 'Automatik' }, FLOW, `${HEAD[stage]}: ${xs.slice(0, 3).map(lotTxt).join(', ')}${xs.length > 3 ? ` und ${xs.length - 3} weitere` : ''}`);
  }
  return fresh.length;
}

async function setWarnDays(c, ctx, articleId, f) {
  const a = (await c.query('SELECT * FROM articles WHERE id=$1 AND company_id=$2 FOR NO KEY UPDATE', [articleId, ctx.company.id])).rows[0];
  if (!a) throw new UserError('Artikel nicht gefunden.', 404);
  const days = str(f.days, 10) === '' ? null : L.int(f.days, 'Vorwarnzeit in Tagen', 1, 730);
  await c.query('UPDATE articles SET warn_days=$2 WHERE id=$1', [a.id, days]);
  await audit(c, ctx, `Artikel ${a.sku}: Vorwarnzeit vor Ablauf ${days ?? WARN_DAYS} Tage`);
  return { message: `Gespeichert: Bei ${a.sku} warnt das System ${days ?? WARN_DAYS} Tage vor Ablauf.` };
}

async function lotOf(c, ctx, f) {
  const x = (await lots(c, ctx.company.id)).find(l => l.article_id === f.article_id && l.batch === str(f.batch, 40) && l.best_before === str(f.best_before, 10));
  if (!x) throw new UserError('Zu dieser Charge gibt es keine Warnung mehr.', 409);
  return x;
}
async function seen(c, ctx, f) {
  await check(c, ctx);
  const x = await lotOf(c, ctx, f);
  if (x.stage === 'abgelaufen') throw new UserError('Abgelaufene Ware bleibt gemeldet, bis sie ausgebucht ist.', 409);
  const r = await c.query(`UPDATE expiry_alerts SET seen_by=$4, seen_at=now() WHERE article_id=$1 AND batch=$2 AND best_before=$3 AND seen_at IS NULL`,
    [x.article_id, x.batch, x.best_before, ctx.user ? ctx.user.id : null]);
  if (r.rowCount) await audit(c, ctx, `Ablaufwarnung ${x.sku}${x.batch ? ` Charge ${x.batch}` : ''} als gesehen markiert`);
  return { message: `In Ordnung. Das System meldet sich wieder, wenn die Ware ${x.stage === 'bald' ? `nur noch ${URGENT_DAYS} Tage haltbar` : 'abgelaufen'} ist.` };
}

// Ware ausbuchen (entsorgt, gespendet, zurück an den Lieferanten). free_units ist die Menge, die der Mensch vor sich sah:
// Stimmt sie nicht mehr, wird nichts gebucht. Deshalb bucht auch ein doppelter Klick nicht zweimal.
async function writeOff(c, ctx, f) {
  const co = ctx.company;
  await L.lockArticles(c, [String(f.article_id)]);
  const x = await lotOf(c, ctx, f);
  const p = x.places.find(l => l.location_id === f.location_id);
  if (!p) throw new UserError('Auf diesem Platz liegt nichts mehr von dieser Charge.', 409);
  const free = Math.floor(p.free_base / x.per_unit);
  if (Number(f.free_units) !== free) throw new UserError(`Der Bestand hat sich inzwischen geändert (frei auf ${p.code}: ${free}). Es wurde nichts gebucht, bitte neu öffnen.`, 409);
  const qty = L.int(f.qty_units, 'Menge');
  if (qty > free) throw new UserError(`Auf ${p.code} sind nur ${free} ${x.unit} frei. Reservierte oder gepackte Ware bitte erst im Auftrag neu zuteilen.`, 409);
  const reason = str(f.reason, 200);
  if (!reason) throw new UserError('Bitte angeben, was mit der Ware passiert.');
  const person = (await c.query('SELECT * FROM staff WHERE id=$1 AND company_id=$2', [f.staff_id || null, co.id])).rows[0];
  if (!person) throw new UserError('Bitte auswählen, wer die Ware ausbucht.');
  const no = await L.whNo(c, co, 'AU'), base = qty * x.per_unit;
  await c.query(`INSERT INTO stock_moves(company_id, article_id, from_loc, qty_base, kind, ref, batch, best_before, staff_id, user_id, reason) VALUES ($1,$2,$3,$4,'ausbuchung',$5,$6,$7,$8,$9,$10)`,
    [co.id, x.article_id, p.location_id, base, no, x.batch, x.best_before, person.id, ctx.user ? ctx.user.id : null, reason]);
  const txt = `${L.fmtQty(x, base)} ${x.sku}${x.batch ? ` Charge ${x.batch}` : ''}`;
  await audit(c, ctx, `Ausbuchung ${no}: ${txt} von ${p.code} durch ${person.name}, Grund: ${reason}`);
  await log(c, ctx, null, `${person.name} hat ${txt} von ${p.code} ausgebucht (${no}): ${reason}`, true);
  return { no, message: `${no}: ${txt} sind ausgebucht.` };
}

module.exports = { FLOW, WARN_DAYS, list, check, setWarnDays, seen, writeOff };
