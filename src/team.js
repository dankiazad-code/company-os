'use strict';
// Schichtplan mit Tausch, Urlaub und Krankmeldung. Eingebunden unter /api/team (Anmeldung und Firma sind dort schon geprüft).
// Rollen: member = eigene Daten und freigegebener Plan, owner/admin = planen und entscheiden.
// Krankmeldungen sieht nur die Person selbst und der Inhaber (owner), nicht der Plattform-Administrator.
const express = require('express');
const db = require('./db');
const ops = require('./ops');
const R = require('./team-regeln');
const { UserError } = ops;

const SHIFT = `s.id, s.user_id, to_char(s.day,'YYYY-MM-DD') AS day, left(s.start_time::text,5) AS start, left(s.end_time::text,5) AS "end",
  s.break_min, s.area, s.note, s.published`;
const ABS = `a.id, a.user_id, a.kind, to_char(a.from_date,'YYYY-MM-DD') AS from_date, to_char(a.to_date,'YYYY-MM-DD') AS to_date, a.note, a.status`;
const manager = req => ['owner', 'admin'].includes(req.role);
const ctxOf = req => ({ company: req.company, user: req.user, ip: req.ip });
const needManager = req => { if (!manager(req)) throw new UserError('Das darf nur der Inhaber der Firma.', 403); };
// Bewusst immer derselbe neutrale Text: Das Protokoll sehen mehr Personen als die Abwesenheit selbst.
const auditAbs = (c, req) => ops.audit(c, ctxOf(req), 'Abwesenheit bearbeitet');

const people = async (c, companyId) => (await c.query(
  `SELECT u.id, COALESCE(NULLIF(u.name,''), u.email) AS name, m.role, p.vacation_days, COALESCE(p.work_days,'{1,2,3,4,5}') AS work_days
     FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN team_profiles p ON p.company_id=m.company_id AND p.user_id=u.id
    WHERE m.company_id=$1 AND u.active ORDER BY 2`, [companyId])).rows;

// Sperrt die Person innerhalb der Firma: So können zwei gleichzeitige Buchungen sich nicht überschneiden.
async function lockPerson(c, companyId, userId) {
  const r = await c.query('SELECT 1 FROM memberships WHERE company_id=$1 AND user_id::text=$2 FOR UPDATE', [companyId, String(userId)]);
  if (!r.rows.length) throw new UserError('Person nicht gefunden.', 404);
}
async function getShift(c, companyId, id, memberView) {
  const s = (await c.query(`SELECT ${SHIFT} FROM shifts s WHERE s.id::text=$1 AND s.company_id=$2 FOR UPDATE`, [String(id), companyId])).rows[0];
  if (!s || (memberView && !s.published)) throw new UserError('Schicht nicht gefunden.', 404);
  return s;
}
// Darf die Person diese Schicht haben? Prüft Überschneidung und Abwesenheit. except: Schichten, die sie gerade abgibt.
async function assertFree(c, companyId, userId, s, except = []) {
  const near = (await c.query(`SELECT ${SHIFT} FROM shifts s WHERE s.company_id=$1 AND s.user_id=$2 AND s.day BETWEEN $3::date-1 AND $3::date+1`, [companyId, userId, s.day])).rows;
  const hit = near.find(x => x.id !== s.id && !except.includes(x.id) && R.overlaps(x, s));
  if (hit) throw new UserError(`Diese Person hat am ${ops.fmtD(hit.day)} schon eine Schicht von ${hit.start} bis ${hit.end} Uhr.`, 409);
  const abs = await c.query(`SELECT 1 FROM absences WHERE company_id=$1 AND user_id=$2 AND status IN ('genehmigt','gemeldet','gesehen') AND $3::date BETWEEN from_date AND to_date`, [companyId, userId, s.day]);
  if (abs.rows.length) throw new UserError('Diese Person ist an dem Tag nicht verfügbar.', 409);
}
const dropSwaps = (c, companyId, shiftIds) => c.query(
  `UPDATE shift_swaps SET status='zurueckgezogen', decided_at=now() WHERE company_id=$1 AND status IN ('offen','zugesagt') AND (shift_id = ANY($2::uuid[]) OR return_shift_id = ANY($2::uuid[]))`, [companyId, shiftIds]);
// Kommende Schichten einer Person in einem Zeitraum öffnen
async function freeShifts(c, companyId, userId, from, to) {
  const start = from > R.today() ? from : R.today();
  const r = await c.query(`UPDATE shifts SET user_id=NULL WHERE company_id=$1 AND user_id=$2 AND day>=$3 AND ($4::date IS NULL OR day<=$4) RETURNING id`, [companyId, userId, start, to]);
  await dropSwaps(c, companyId, r.rows.map(x => x.id));
  return r.rows.length;
}
const freed = n => (n ? ` ${n === 1 ? 'Eine Schicht ist' : n + ' Schichten sind'} jetzt offen und neu zu besetzen.` : '');

// Wird aufgerufen, wenn jemand den Zugang zur Firma verliert
async function onMemberRemoved(c, companyId, userId) {
  await freeShifts(c, companyId, userId, R.today(), null);
  await c.query(`UPDATE shift_swaps SET status='zurueckgezogen', decided_at=now() WHERE company_id=$1 AND status IN ('offen','zugesagt') AND $2::uuid IN (from_user, to_user, accepted_by)`, [companyId, userId]);
  await c.query(`DELETE FROM absences WHERE company_id=$1 AND user_id=$2 AND status='beantragt'`, [companyId, userId]);
}
// Krankmeldungen werden 24 Monate nach ihrem Ende gelöscht
const purgeSick = c => c.query(`DELETE FROM absences WHERE kind='krank' AND to_date < current_date - interval '24 months'`);

async function overview(c, req) {
  const cid = req.company.id, me = req.user.id, mgr = manager(req);
  const week = R.monday(R.isDay(req.query.week) ? req.query.week : R.today());
  const end = R.addDays(week, 6), year = +R.today().slice(0, 4);
  const [ps, around, mine, swaps, abs] = await Promise.all([
    people(c, cid),
    c.query(`SELECT ${SHIFT}, u.name AS former FROM shifts s LEFT JOIN users u ON u.id=s.user_id WHERE s.company_id=$1 AND s.day BETWEEN $2::date-1 AND $3::date+1 AND (s.published OR $4) ORDER BY s.day, s.start_time`, [cid, week, end, mgr]),
    c.query(`SELECT ${SHIFT} FROM shifts s WHERE s.company_id=$1 AND s.user_id=$2 AND s.published AND s.day>=$3 ORDER BY s.day, s.start_time LIMIT 20`, [cid, me, R.today()]),
    c.query(`SELECT w.id, w.from_user, w.to_user, w.accepted_by, w.note, w.status, w.shift_id, w.return_shift_id,
        (SELECT row_to_json(x) FROM (SELECT ${SHIFT} FROM shifts s WHERE s.id=w.shift_id) x) AS shift,
        (SELECT row_to_json(x) FROM (SELECT ${SHIFT} FROM shifts s WHERE s.id=w.return_shift_id) x) AS return_shift
       FROM shift_swaps w JOIN shifts sh ON sh.id=w.shift_id
      WHERE w.company_id=$1 AND ((w.status IN ('offen','zugesagt') AND sh.day>=$4::date) OR w.decided_at > now() - interval '14 days')
        AND ($3 OR $2::uuid IN (w.from_user, w.to_user, w.accepted_by) OR (w.status='offen' AND w.to_user IS NULL))
      ORDER BY w.created_at DESC LIMIT 100`, [cid, me, mgr, R.today()]),
    c.query(`SELECT ${ABS} FROM absences a WHERE a.company_id=$1 AND (a.user_id=$2 OR (a.kind='urlaub' AND $3) OR (a.kind='krank' AND $4))
        AND a.to_date >= make_date($5,1,1) ORDER BY a.from_date`, [cid, me, mgr, req.role === 'owner', year]),
  ]);
  const byId = new Map(ps.map(p => [p.id, p]));
  const inWeek = around.rows.filter(s => s.day >= week && s.day <= end);
  const warn = mgr ? R.warnings(around.rows) : {};
  for (const s of inWeek) { s.warn = warn[s.id] || []; if (!s.user_id || byId.has(s.user_id)) delete s.former; }
  const future = (await c.query(`SELECT user_id, to_char(day,'YYYY-MM-DD') AS day FROM shifts WHERE company_id=$1 AND user_id IS NOT NULL AND day>=$2`, [cid, R.today()])).rows;
  for (const a of abs.rows) {
    const p = byId.get(a.user_id);
    if (a.kind === 'urlaub') a.days = R.vacationDays(a.from_date, a.to_date, p?.work_days);
    if (mgr) a.shifts = future.filter(s => s.user_id === a.user_id && s.day >= a.from_date && s.day <= a.to_date).length;
  }
  const balance = p => {
    const sum = st => abs.rows.filter(a => a.user_id === p.id && a.kind === 'urlaub' && a.status === st).reduce((n, a) => n + R.vacationDays(a.from_date, a.to_date, p.work_days, year), 0);
    const taken = sum('genehmigt');
    return { total: p.vacation_days, taken, pending: sum('beantragt'), left: p.vacation_days === null ? null : p.vacation_days - taken };
  };
  const days = [...Array(7)].map((_, i) => R.addDays(week, i)).map(d => ({ day: d, holiday: R.holiday(d) }));
  const todo = {
    swaps: swaps.rows.filter(w => (mgr && w.status === 'zugesagt') || (w.status === 'offen' && w.from_user !== me && (w.to_user === me || !w.to_user))).length,
    absences: mgr ? abs.rows.filter(a => byId.has(a.user_id) && ['beantragt', 'gemeldet'].includes(a.status)).length : 0,
  };
  return {
    me, manager: mgr, seesSick: req.role === 'owner', today: R.today(), year, week, days, todo,
    // Kontingente und Arbeitstage sind nur für den Inhaber und die Person selbst
    people: ps.map(p => (mgr || p.id === me ? { ...p, balance: balance(p) } : { id: p.id, name: p.name })),
    shifts: inWeek, mine: mine.rows, swaps: swaps.rows, absences: abs.rows.filter(a => byId.has(a.user_id)),
  };
}

function cleanShift(b) {
  const s = { day: b.day, start: ops.str(b.start, 5), end: ops.str(b.end, 5), break_min: Math.round(Number(b.break_min) || 0), area: ops.str(b.area, 60), note: ops.str(b.note, 300) };
  if (!R.isDay(s.day)) throw new UserError('Bitte einen gültigen Tag wählen.');
  if (![s.start, s.end].every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new UserError('Bitte Beginn und Ende eintragen.');
  if (s.start === s.end) throw new UserError('Beginn und Ende dürfen nicht gleich sein.');
  const [a, e] = R.span(s);
  if (s.break_min < 0 || s.break_min > 240 || s.break_min >= e - a) throw new UserError('Die Pause passt nicht zur Schicht.');
  return s;
}

const router = express.Router();
const { tx } = db;
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
// Ändernde Route: läuft in einer Transaktion und antwortet mit { message, … }
const post = (method, path, fn) => router[method](path, wrap(async (req, res) => {
  const r = await tx(c => fn(c, req, req.body || {}));
  res.json({ ok: true, ...(typeof r === 'string' ? { message: r } : r) });
}));

router.get('/', wrap(async (req, res) => res.json(await overview(db.pool, req))));

// ---------- Schichten ----------
post('post', '/shifts', async (c, req, b) => {
  needManager(req);
  const s = cleanShift(b), uid = b.user_id || null;
  if (uid) { await lockPerson(c, req.company.id, uid); await assertFree(c, req.company.id, uid, s); }
  const id = (await c.query(`INSERT INTO shifts(company_id,user_id,day,start_time,end_time,break_min,area,note,published) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [req.company.id, uid, s.day, s.start, s.end, s.break_min, s.area, s.note, !!b.published])).rows[0].id;
  await ops.audit(c, ctxOf(req), `Schicht am ${ops.fmtD(s.day)} angelegt`);
  return { id, message: b.published ? 'Schicht angelegt und freigegeben.' : 'Schicht als Entwurf angelegt.' };
});
post('put', '/shifts/:id', async (c, req, b) => {
  needManager(req);
  const old = await getShift(c, req.company.id, req.params.id);
  const s = { ...cleanShift(b), id: old.id }, uid = b.user_id || null;
  if (uid) { await lockPerson(c, req.company.id, uid); await assertFree(c, req.company.id, uid, s); }
  await c.query('UPDATE shifts SET user_id=$2, day=$3, start_time=$4, end_time=$5, break_min=$6, area=$7, note=$8, published=$9 WHERE id=$1',
    [old.id, uid, s.day, s.start, s.end, s.break_min, s.area, s.note, !!b.published]);
  if (uid !== old.user_id || !b.published || ['day', 'start', 'end'].some(k => s[k] !== old[k])) await dropSwaps(c, req.company.id, [old.id]);
  await ops.audit(c, ctxOf(req), `Schicht am ${ops.fmtD(s.day)} geändert`);
  return 'Schicht gespeichert.';
});
post('delete', '/shifts/:id', async (c, req) => {
  needManager(req);
  const s = await getShift(c, req.company.id, req.params.id);
  await dropSwaps(c, req.company.id, [s.id]);
  await c.query('DELETE FROM shifts WHERE id=$1', [s.id]);
  await ops.audit(c, ctxOf(req), `Schicht am ${ops.fmtD(s.day)} gelöscht`);
  return 'Schicht gelöscht.';
});
const weekOf = req => { if (!R.isDay(req.params.day)) throw new UserError('Ungültige Woche.'); return R.monday(req.params.day); };
post('post', '/weeks/:day/publish', async (c, req) => {
  needManager(req);
  const w = weekOf(req);
  const n = (await c.query('UPDATE shifts SET published=true WHERE company_id=$1 AND NOT published AND day BETWEEN $2::date AND $2::date+6', [req.company.id, w])).rowCount;
  if (!n) throw new UserError('In dieser Woche gibt es keine Entwürfe.');
  await ops.audit(c, ctxOf(req), `Schichtplan ab ${ops.fmtD(w)} freigegeben (${n} Schichten)`);
  return `Plan freigegeben. ${n === 1 ? 'Eine Schicht ist' : n + ' Schichten sind'} jetzt für alle sichtbar.`;
});
post('post', '/weeks/:day/copy', async (c, req) => {
  needManager(req);
  const w = weekOf(req);
  await c.query('SELECT 1 FROM companies WHERE id=$1 FOR UPDATE', [req.company.id]); // doppelter Klick kopiert nicht zweimal
  if ((await c.query('SELECT 1 FROM shifts WHERE company_id=$1 AND day BETWEEN $2::date AND $2::date+6 LIMIT 1', [req.company.id, w])).rows.length) throw new UserError('In dieser Woche stehen schon Schichten. Kopiert wird nur in eine leere Woche.', 409);
  const prev = (await c.query(`SELECT ${SHIFT} FROM shifts s WHERE s.company_id=$1 AND s.day BETWEEN $2::date-7 AND $2::date-1 ORDER BY s.day, s.start_time`, [req.company.id, w])).rows;
  if (!prev.length) throw new UserError('In der Vorwoche gibt es keine Schichten.');
  let open = 0;
  for (const s of prev) {
    const n = { ...s, id: null, day: R.addDays(s.day, 7) };
    let uid = s.user_id;
    if (uid) try { await lockPerson(c, req.company.id, uid); await assertFree(c, req.company.id, uid, n); } catch (e) { if (!(e instanceof UserError)) throw e; uid = null; open++; }
    await c.query('INSERT INTO shifts(company_id,user_id,day,start_time,end_time,break_min,area,note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [req.company.id, uid, n.day, n.start, n.end, n.break_min, n.area, n.note]);
  }
  await ops.audit(c, ctxOf(req), `Schichtplan ab ${ops.fmtD(w)} aus der Vorwoche kopiert`);
  return `${prev.length} Schichten als Entwurf kopiert.${open ? ` ${open} davon ${open === 1 ? 'ist' : 'sind'} offen, weil die Person nicht verfügbar ist.` : ''}`;
});

// ---------- Tausch ----------
const upcoming = s => { if (s.day < R.today()) throw new UserError('Diese Schicht liegt in der Vergangenheit.'); };
async function newSwap(c, req, v) {
  try {
    await c.query(`INSERT INTO shift_swaps(company_id,shift_id,from_user,to_user,return_shift_id,accepted_by,note,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [req.company.id, v.shift, v.from || null, v.to || null, v.ret || null, v.accepted || null, v.note || '', v.accepted ? 'zugesagt' : 'offen']);
  } catch (e) { if (e.code === '23505') throw new UserError('Für diese Schicht läuft schon eine Anfrage.', 409); throw e; }
}
post('post', '/shifts/:id/swap', async (c, req, b) => {
  const s = await getShift(c, req.company.id, req.params.id, true);
  if (s.user_id !== req.user.id) throw new UserError('Du kannst nur deine eigenen Schichten tauschen.', 403);
  upcoming(s);
  let to = b.to_user || null, ret = null;
  if (b.return_shift_id) {
    ret = await getShift(c, req.company.id, b.return_shift_id, true);
    if (!ret.user_id || ret.user_id === req.user.id) throw new UserError('Bitte die Schicht einer anderen Person wählen.');
    upcoming(ret);
    to = ret.user_id;
  }
  if (to === req.user.id) throw new UserError('Bitte eine andere Person wählen.');
  if (to) await lockPerson(c, req.company.id, to);
  await newSwap(c, req, { shift: s.id, from: req.user.id, to, ret: ret?.id, note: ops.str(b.note, 300) });
  return 'Anfrage verschickt. Nach der Zusage entscheidet der Inhaber.';
});
post('post', '/shifts/:id/claim', async (c, req) => {
  const s = await getShift(c, req.company.id, req.params.id, true);
  if (s.user_id) throw new UserError('Diese Schicht ist schon vergeben.', 409);
  upcoming(s);
  await lockPerson(c, req.company.id, req.user.id);
  await assertFree(c, req.company.id, req.user.id, s);
  await newSwap(c, req, { shift: s.id, accepted: req.user.id });
  return 'Danke! Der Inhaber bestätigt die Übernahme noch.';
});
post('post', '/swaps/:id/:action(accept|decline|withdraw|approve|reject)', async (c, req) => {
  const cid = req.company.id, me = req.user.id, a = req.params.action;
  const w = (await c.query('SELECT * FROM shift_swaps WHERE id::text=$1 AND company_id=$2 FOR UPDATE', [req.params.id, cid])).rows[0];
  const involved = w && [w.from_user, w.to_user, w.accepted_by].includes(me);
  if (!w || (!manager(req) && !involved && !(w.status === 'offen' && !w.to_user))) throw new UserError('Anfrage nicht gefunden.', 404);
  const need = { accept: ['offen'], decline: ['offen'], withdraw: ['offen', 'zugesagt'], approve: ['zugesagt'], reject: ['offen', 'zugesagt'] }[a];
  if (!need.includes(w.status)) throw new UserError('Diese Anfrage ist schon erledigt.', 409);
  const set = st => c.query(`UPDATE shift_swaps SET status=$2, decided_at=now() WHERE id=$1`, [w.id, st]);

  if (a === 'withdraw') {
    if (me !== (w.from_user || w.accepted_by)) throw new UserError('Nur wer angefragt hat, kann zurückziehen.', 403);
    await set('zurueckgezogen'); return 'Anfrage zurückgezogen.';
  }
  if (a === 'decline') {
    if (w.to_user !== me) throw new UserError('Diese Anfrage richtet sich nicht an dich.', 403);
    await set('abgelehnt'); return 'Anfrage abgelehnt.';
  }
  if (a === 'reject') { needManager(req); await set('abgelehnt'); await ops.audit(c, ctxOf(req), 'Schichttausch abgelehnt'); return 'Tausch abgelehnt. Der Plan bleibt, wie er ist.'; }

  // Zusage und Genehmigung prüfen beide den aktuellen Plan
  if (a === 'approve') needManager(req);
  else if (me === w.from_user || (w.to_user && w.to_user !== me)) throw new UserError('Diese Anfrage richtet sich nicht an dich.', 403);
  const taker = a === 'accept' ? me : w.accepted_by;
  const got = {};
  for (const id of [w.shift_id, w.return_shift_id].filter(Boolean).sort()) got[id] = await getShift(c, cid, id);
  const s = got[w.shift_id], ret = w.return_shift_id ? got[w.return_shift_id] : null;
  if (s.user_id !== w.from_user || (ret && ret.user_id !== taker)) throw new UserError('Der Plan hat sich inzwischen geändert. Bitte neu anfragen.', 409);
  upcoming(s); if (ret) upcoming(ret);
  for (const u of [taker, w.from_user].filter(Boolean).sort()) await lockPerson(c, cid, u);
  await assertFree(c, cid, taker, s, ret ? [ret.id] : []);
  if (ret) await assertFree(c, cid, w.from_user, ret, [s.id]);
  if (a === 'accept') {
    await c.query(`UPDATE shift_swaps SET status='zugesagt', accepted_by=$2 WHERE id=$1`, [w.id, me]);
    return 'Zugesagt. Jetzt entscheidet noch der Inhaber.';
  }
  await set('genehmigt');
  await dropSwaps(c, cid, [s.id, ret?.id].filter(Boolean));
  await c.query('UPDATE shifts SET user_id=$2 WHERE id=$1', [s.id, taker]);
  if (ret) await c.query('UPDATE shifts SET user_id=$2 WHERE id=$1', [ret.id, w.from_user]);
  await ops.audit(c, ctxOf(req), `Schichttausch am ${ops.fmtD(s.day)} genehmigt`);
  return 'Genehmigt. Der Plan ist angepasst.';
});

// ---------- Urlaub und Krankmeldung ----------
post('post', '/absences', async (c, req, b) => {
  const cid = req.company.id, kind = b.kind === 'krank' ? 'krank' : b.kind === 'urlaub' ? 'urlaub' : null;
  if (!kind) throw new UserError('Bitte Urlaub oder Krankmeldung wählen.');
  const uid = b.user_id || req.user.id;
  if (uid !== req.user.id && !(kind === 'krank' ? req.role === 'owner' : manager(req))) throw new UserError('Das darf nur der Inhaber der Firma.', 403);
  const { from, to } = b, t = R.today();
  if (!R.isDay(from) || !R.isDay(to)) throw new UserError('Bitte Beginn und Ende eintragen.');
  if (to < from) throw new UserError('Das Ende liegt vor dem Beginn.');
  if (to > R.addDays(from, 366)) throw new UserError('Der Zeitraum ist zu lang.');
  if (kind === 'krank' && (from < R.addDays(t, -14) || from > R.addDays(t, 1))) throw new UserError('Der Beginn darf höchstens 14 Tage zurück und nicht weiter als morgen liegen.');
  if (kind === 'urlaub' && uid === req.user.id && from < t && !manager(req)) throw new UserError('Urlaub lässt sich nicht rückwirkend beantragen.');
  await lockPerson(c, cid, uid);
  const p = (await people(c, cid)).find(x => x.id === uid);
  if (kind === 'urlaub' && !R.vacationDays(from, to, p?.work_days)) throw new UserError('In diesem Zeitraum liegt kein Arbeitstag.');
  if ((await c.query(`SELECT 1 FROM absences WHERE company_id=$1 AND user_id=$2 AND kind=$3 AND status<>'abgelehnt' AND from_date<=$5 AND to_date>=$4`, [cid, uid, kind, from, to])).rows.length) throw new UserError('Für diesen Zeitraum gibt es schon einen Eintrag.', 409);
  const status = kind === 'krank' ? (uid === req.user.id && req.role !== 'owner' ? 'gemeldet' : 'gesehen') : manager(req) ? 'genehmigt' : 'beantragt';
  const id = (await c.query('INSERT INTO absences(company_id,user_id,kind,from_date,to_date,note,status) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [cid, uid, kind, from, to, kind === 'urlaub' ? ops.str(b.note, 300) : '', status])).rows[0].id;
  const n = ['genehmigt', 'gesehen'].includes(status) ? await freeShifts(c, cid, uid, from, to) : 0;
  await auditAbs(c, req);
  return { id, message: { beantragt: 'Urlaub beantragt. Der Inhaber entscheidet.', genehmigt: 'Urlaub eingetragen.' + freed(n), gesehen: 'Krankmeldung eingetragen.' + freed(n), gemeldet: 'Krankmeldung ist angekommen. Gute Besserung!' }[status] };
});
async function getAbsence(c, req) {
  const a = (await c.query(`SELECT ${ABS} FROM absences a WHERE a.id::text=$1 AND a.company_id=$2 FOR UPDATE`, [req.params.id, req.company.id])).rows[0];
  if (!a || (a.user_id !== req.user.id && !(a.kind === 'krank' ? req.role === 'owner' : manager(req)))) throw new UserError('Eintrag nicht gefunden.', 404);
  return a;
}
// Krankmeldung verlängern oder früher beenden
post('put', '/absences/:id', async (c, req, b) => {
  const a = await getAbsence(c, req);
  if (a.kind !== 'krank') throw new UserError('Bitte den Urlaub stornieren und neu eintragen.');
  if (!R.isDay(b.to) || b.to < a.from_date) throw new UserError('Das Ende liegt vor dem Beginn.');
  if (b.to > R.addDays(a.from_date, 730)) throw new UserError('Der Zeitraum ist zu lang.');
  await lockPerson(c, req.company.id, a.user_id);
  if ((await c.query(`SELECT 1 FROM absences WHERE company_id=$1 AND user_id=$2 AND kind='krank' AND id<>$3 AND from_date<=$5 AND to_date>=$4`, [req.company.id, a.user_id, a.id, a.from_date, b.to])).rows.length) throw new UserError('Für diesen Zeitraum gibt es schon einen Eintrag.', 409);
  // Verlängert die Person selbst, muss der Inhaber es wieder sehen
  const own = a.user_id === req.user.id && req.role !== 'owner';
  await c.query('UPDATE absences SET to_date=$2, status=$3 WHERE id=$1', [a.id, b.to, own ? (b.to > a.to_date ? 'gemeldet' : a.status) : 'gesehen']);
  const n = own ? 0 : await freeShifts(c, req.company.id, a.user_id, a.from_date, b.to);
  await auditAbs(c, req);
  return 'Ende geändert.' + freed(n);
});
post('post', '/absences/:id/:action(approve|reject|seen|cancel)', async (c, req) => {
  const a = await getAbsence(c, req), act = req.params.action;
  const done = async (sql, msg) => { await c.query(sql, [a.id]); await auditAbs(c, req); return msg; };
  if (act === 'cancel') {
    if (a.kind === 'urlaub' && !manager(req) && a.status !== 'beantragt') throw new UserError('Genehmigten Urlaub kann nur der Inhaber stornieren.', 403);
    if (a.kind === 'krank' && a.status !== 'gemeldet' && req.role !== 'owner') throw new UserError('Der Inhaber hat die Meldung schon gesehen. Bitte stattdessen das Ende ändern.', 409);
    return done('DELETE FROM absences WHERE id=$1', 'Eintrag gelöscht.');
  }
  needManager(req);
  if (a.status !== (act === 'seen' ? 'gemeldet' : 'beantragt')) throw new UserError('Dieser Eintrag ist schon bearbeitet.', 409);
  if (act === 'reject') return done(`UPDATE absences SET status='abgelehnt' WHERE id=$1`, 'Urlaub abgelehnt.');
  await lockPerson(c, req.company.id, a.user_id);
  const n = await freeShifts(c, req.company.id, a.user_id, a.from_date, a.to_date);
  return done(`UPDATE absences SET status='${act === 'seen' ? 'gesehen' : 'genehmigt'}' WHERE id=$1`, (act === 'seen' ? 'Zur Kenntnis genommen.' : 'Urlaub genehmigt.') + freed(n));
});
post('put', '/people/:id', async (c, req, b) => {
  needManager(req);
  await lockPerson(c, req.company.id, req.params.id);
  const v = b.vacation_days === '' || b.vacation_days == null ? null : Number(String(b.vacation_days).replace(',', '.'));
  if (v !== null && !(v >= 0 && v <= 99)) throw new UserError('Bitte die Urlaubstage als Zahl eingeben.');
  const wd = [...new Set((Array.isArray(b.work_days) ? b.work_days : []).map(Number))].filter(d => d >= 1 && d <= 7 && Number.isInteger(d)).sort();
  if (!wd.length) throw new UserError('Bitte mindestens einen Arbeitstag wählen.');
  await c.query(`INSERT INTO team_profiles(company_id,user_id,vacation_days,work_days) VALUES ($1,$2,$3,$4)
    ON CONFLICT (company_id,user_id) DO UPDATE SET vacation_days=EXCLUDED.vacation_days, work_days=EXCLUDED.work_days`, [req.company.id, req.params.id, v, wd]);
  await ops.audit(c, ctxOf(req), 'Urlaubsanspruch oder Arbeitstage geändert');
  return 'Gespeichert.';
});

module.exports = { router, onMemberRemoved, purgeSick, people, manager };
