'use strict';
// Handy-App für Mitarbeiter: Aufgaben, Scannen, Zeiterfassung, Fotos. Buchungen im Lager laufen über src/lager.js,
// damit Handy und Büro dieselben Regeln haben.
const express = require('express');
const QR = require('qrcode');
const ops = require('./ops');
const L = require('./lager');
const T = require('./touren');
const { toCsv } = require('./csv');
const push = require('./push');
const X = require('./app-extras');
const { parseCode, normCode } = require('../public/app/codes');
const { UserError, str, audit } = ops;

const TZ = 'Europe/Berlin';
const HOUR = 3600e3;
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
const escH = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Barcodes ----------
async function articleOf(c, co, id) {
  const r = isUuid(id) ? await c.query('SELECT * FROM articles WHERE id=$1 AND company_id=$2', [id, co.id]) : { rows: [] };
  if (!r.rows.length) throw new UserError('Artikel nicht gefunden.', 404);
  return r.rows[0];
}
// Was gehört zu diesem Code? Reihenfolge: hinterlegter Barcode, Artikelnummer, Lagerplatz, Beleg, Kunde, Charge
async function scan(db, co, raw) {
  const p = parseCode(raw);
  if (!p.text) throw new UserError('Es wurde kein Code gelesen.');
  const hit = (type, id, extra) => ({ type, id, code: p.text, batch: p.batch, best_before: p.best_before, ...extra });
  const first = async (sql, args = [co.id, p.text]) => (await db.query(sql, args)).rows[0];
  let r = await first('SELECT article_id FROM article_barcodes WHERE company_id=$1 AND code=$2');
  if (r) return hit('article', r.article_id);
  if ((r = await first('SELECT id FROM articles WHERE company_id=$1 AND upper(sku)=$2'))) return hit('article', r.id);
  if ((r = await first('SELECT id FROM locations WHERE company_id=$1 AND upper(code)=$2'))) return hit('location', r.id);
  if ((r = await first('SELECT id, status FROM purchase_orders WHERE company_id=$1 AND upper(no)=$2'))) return hit('po', r.id, { status: r.status });
  if ((r = await first('SELECT order_id FROM picks WHERE company_id=$1 AND upper(no)=$2'))) return hit('order', r.order_id);
  if ((r = await first('SELECT order_id FROM delivery_notes WHERE company_id=$1 AND upper(no)=$2'))) return hit('order', r.order_id);
  if ((r = await first('SELECT id, type, customer_id FROM documents WHERE company_id=$1 AND upper(no)=$2'))) return r.type === 'Auftrag' ? hit('order', r.id) : hit('customer', r.customer_id);
  if ((r = await first('SELECT id FROM customers WHERE company_id=$1 AND upper(no)=$2'))) return hit('customer', r.id);
  if ((r = await first('SELECT article_id, batch FROM receipts WHERE company_id=$1 AND upper(batch)=$2 LIMIT 1'))) return hit('article', r.article_id, { batch: r.batch });
  return hit('unknown', null);
}

async function assignBarcode(c, ctx, articleId, raw) {
  const co = ctx.company, a = await articleOf(c, co, articleId), code = parseCode(raw).text;
  if (code.length < 4) throw new UserError('Der Barcode ist zu kurz.');
  const other = (await c.query('SELECT sku FROM articles WHERE company_id=$1 AND upper(sku)=$2 AND id<>$3', [co.id, code, a.id])).rows[0]
    || (await c.query('SELECT code FROM locations WHERE company_id=$1 AND upper(code)=$2', [co.id, code])).rows[0];
  if (other) throw new UserError(`${code} ist schon eine Artikelnummer oder ein Lagerplatz.`, 409);
  await c.query('INSERT INTO article_barcodes(company_id, code, article_id, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [co.id, code, a.id, ctx.user.id]);
  const now = (await c.query('SELECT b.article_id, a.sku FROM article_barcodes b JOIN articles a ON a.id=b.article_id WHERE b.company_id=$1 AND b.code=$2', [co.id, code])).rows[0];
  if (now.article_id !== a.id) throw new UserError(`Dieser Barcode gehört schon zu ${now.sku}. Bitte dort zuerst entfernen.`, 409);
  await audit(c, ctx, `Barcode ${code} zu Artikel ${a.sku} hinterlegt`);
  return { message: `Barcode gehört jetzt zu ${a.sku}.`, code };
}
async function removeBarcode(c, ctx, articleId, code) {
  const a = await articleOf(c, ctx.company, articleId);
  const r = await c.query('DELETE FROM article_barcodes WHERE company_id=$1 AND article_id=$2 AND code=$3', [ctx.company.id, a.id, String(code)]);
  if (!r.rowCount) throw new UserError('Barcode nicht gefunden.', 404);
  await audit(c, ctx, `Barcode ${code} von Artikel ${a.sku} entfernt`);
  return { message: 'Barcode entfernt.' };
}

// Benutzer als Person im Lager-Team führen, damit Buchungen den richtigen Namen tragen
async function myStaff(c, ctx) {
  const co = ctx.company, u = ctx.user, name = u.name || u.email;
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('staff:' || $1::text || $2::text))`, [co.id, u.id]);
  let s = (await c.query('SELECT * FROM staff WHERE company_id=$1 AND user_id=$2', [co.id, u.id])).rows[0];
  if (!s) s = (await c.query(`UPDATE staff SET user_id=$2 WHERE id=(SELECT id FROM staff WHERE company_id=$1 AND active AND user_id IS NULL AND lower(name)=lower($3) ORDER BY created_at LIMIT 1) RETURNING *`, [co.id, u.id, name])).rows[0];
  if (!s) {
    s = (await c.query(`INSERT INTO staff(company_id, name, role, user_id) VALUES ($1,$2,'Handy-App',$3) RETURNING *`, [co.id, name, u.id])).rows[0];
    await audit(c, ctx, `Person ${name} im Lager-Team angelegt (Handy-App)`);
  }
  return s;
}

// ---------- Aufgaben und Stammdaten für den Startbildschirm ----------
async function home(db, co, user) {
  const id = co.id, q = (sql, a = [id]) => db.query(sql, a).then(r => r.rows);
  const [receive, orders, drafts, leads, locations, articles, time, tours] = await Promise.all([
    q(`SELECT po.id, po.no, po.supplier, po.qty_units, po.expected, po.article_id, a.sku, a.name, a.unit FROM purchase_orders po JOIN articles a ON a.id=po.article_id
        WHERE po.company_id=$1 AND po.status='offen' ORDER BY po.expected NULLS LAST, po.created_at LIMIT 200`),
    q(`SELECT d.id, d.no, cu.name AS customer, d.date, p.status AS pick, dn.no AS dn_no, dn.handed_at, dn.delivered_at, dn.deviation
         FROM documents d JOIN customers cu ON cu.id=d.customer_id LEFT JOIN picks p ON p.order_id=d.id LEFT JOIN delivery_notes dn ON dn.pick_id=p.id
        WHERE d.company_id=$1 AND d.type='Auftrag' AND d.status='in Arbeit'
          AND EXISTS (SELECT 1 FROM document_lines l WHERE l.document_id=d.id AND l.article_id IS NOT NULL)
        ORDER BY d.date LIMIT 300`),
    q(`SELECT d.id, d.no, d.gross, d.date, d.customer_id, cu.name AS customer FROM documents d JOIN customers cu ON cu.id=d.customer_id
        WHERE d.company_id=$1 AND d.type='Angebot' AND d.status='Entwurf' ORDER BY d.date LIMIT 100`),
    q(`SELECT id, no, name, source, created_at FROM customers WHERE company_id=$1 AND stage='Lead' AND NOT anonymized ORDER BY created_at DESC LIMIT 50`),
    q('SELECT id, code, name, kind FROM locations WHERE company_id=$1 ORDER BY kind, code'),
    q('SELECT id, sku, name, unit, per_unit, base_unit, track_batch FROM articles WHERE company_id=$1 ORDER BY sku'),
    timeState(db, co, user),
    T.forDriver(db, co, user.id),
  ]);
  const step = o => (o.delivered_at ? (o.deviation === 'offen' ? 'klaeren' : 'fertig') : o.handed_at ? 'zustellen' : o.dn_no ? 'uebergeben' : o.pick === 'gepackt' ? 'lieferschein' : o.pick ? 'packen' : 'zuteilen');
  return { receive, orders: orders.map(o => ({ id: o.id, no: o.no, customer: o.customer, date: o.date, step: step(o) })), drafts, leads, locations, articles, time, tours };
}

async function articleView(db, co, id) {
  const a = await articleOf(db, co, id);
  const [lots, codes, pos] = await Promise.all([
    L.lots(db, co.id, [a.id]),
    db.query('SELECT code FROM article_barcodes WHERE article_id=$1 ORDER BY created_at', [a.id]),
    db.query(`SELECT id, no, supplier, qty_units, expected FROM purchase_orders WHERE article_id=$1 AND status='offen' ORDER BY expected NULLS LAST, created_at`, [a.id]),
  ]);
  return { ...a, lots: lots.filter(l => l.qty > 0), barcodes: codes.rows.map(r => r.code), purchaseOrders: pos.rows };
}
async function locationView(db, co, id) {
  const l = isUuid(id) && (await db.query('SELECT * FROM locations WHERE id=$1 AND company_id=$2', [id, co.id])).rows[0];
  if (!l) throw new UserError('Lagerplatz nicht gefunden.', 404);
  const arts = new Map((await db.query('SELECT * FROM articles WHERE company_id=$1', [co.id])).rows.map(a => [a.id, a]));
  const lots = (await L.lots(db, co.id)).filter(x => x.location_id === l.id && x.qty > 0)
    .map(x => { const a = arts.get(x.article_id); return { ...x, sku: a.sku, name: a.name, unit: a.unit, per_unit: a.per_unit, base_unit: a.base_unit }; });
  return { ...l, lots };
}
async function orderView(db, co, id) {
  if (!isUuid(id)) throw new UserError('Auftrag nicht gefunden.', 404);
  const d = await ops.getDoc(db, co.id, id);
  if (d.type !== 'Auftrag') throw new UserError('Das ist kein Auftrag.');
  const cu = await ops.getCustomer(db, co.id, d.customer_id);
  const pick = (await db.query('SELECT p.*, l.code AS to_code FROM picks p JOIN locations l ON l.id=p.to_loc WHERE p.order_id=$1', [d.id])).rows[0] || null;
  if (pick) {
    pick.lines = await L.pickLines(db, co.id, pick.id);
    const codes = (await db.query('SELECT article_id, code FROM article_barcodes WHERE article_id = ANY($1::uuid[])', [pick.lines.map(l => l.article_id)])).rows;
    for (const l of pick.lines) l.barcodes = codes.filter(x => x.article_id === l.article_id).map(x => x.code);
  }
  const dn = pick ? (await db.query('SELECT * FROM delivery_notes WHERE pick_id=$1', [pick.id])).rows[0] || null : null;
  const photos = dn ? (await db.query('SELECT id, kind, note, created_at FROM photos WHERE delivery_note_id=$1 ORDER BY created_at', [dn.id])).rows : [];
  if (dn) dn.signatures = (await db.query('SELECT role, name, signed_at FROM signatures WHERE delivery_note_id=$1', [dn.id])).rows;
  return { id: d.id, no: d.no, status: d.status, customer_ref: d.customer_ref, ship_hint: d.ship_hint,
    customer: { id: cu.id, name: cu.name, street: cu.street, zip: cu.zip, city: cu.city, phone: cu.phone }, lines: await ops.linesOf(db, d.id), pick, dn, photos, tour: (await T.ofOrders(db, co, d.id))[0] || null };
}
const like = s => '%' + s.replace(/[\\%_]/g, '\\$&') + '%';
async function search(db, co, term) {
  const t = str(term, 80);
  if (t.length < 2) return { customers: [], articles: [], orders: [] };
  const a = [co.id, like(t)];
  const [customers, articles, orders] = await Promise.all([
    db.query(`SELECT id, no, name, city, phone FROM customers WHERE company_id=$1 AND (name ILIKE $2 OR contact ILIKE $2 OR no ILIKE $2 OR city ILIKE $2 OR phone ILIKE $2 OR email ILIKE $2) ORDER BY name LIMIT 20`, a),
    db.query(`SELECT id, sku, name FROM articles WHERE company_id=$1 AND (sku ILIKE $2 OR name ILIKE $2 OR EXISTS (SELECT 1 FROM article_barcodes b WHERE b.article_id=articles.id AND b.code ILIKE $2)) ORDER BY sku LIMIT 20`, a),
    db.query(`SELECT d.id, d.no, d.status, cu.name AS customer FROM documents d JOIN customers cu ON cu.id=d.customer_id
               WHERE d.company_id=$1 AND d.type='Auftrag' AND (d.no ILIKE $2 OR d.customer_ref ILIKE $2 OR cu.name ILIKE $2) ORDER BY d.date DESC LIMIT 20`, a),
  ]);
  return { customers: customers.rows, articles: articles.rows, orders: orders.rows };
}
async function customerView(db, co, id) {
  if (!isUuid(id)) throw new UserError('Kunde nicht gefunden.', 404);
  const cu = await ops.getCustomer(db, co.id, id);
  const docs = (await db.query('SELECT id, no, type, status, gross, date, due FROM documents WHERE customer_id=$1 ORDER BY date DESC, no DESC LIMIT 30', [cu.id])).rows;
  const photos = (await db.query('SELECT id, kind, note, created_at FROM photos WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 60', [cu.id])).rows;
  return { ...cu, documents: docs, photos };
}
// Notiz anhängen statt überschreiben: im Büro kann gleichzeitig jemand am selben Kunden arbeiten
async function addNote(c, ctx, id, text) {
  const t = str(text, 1000);
  if (!t) throw new UserError('Bitte eine Notiz eingeben.');
  if (!isUuid(id)) throw new UserError('Kunde nicht gefunden.', 404);
  const cu = (await c.query('SELECT * FROM customers WHERE id=$1 AND company_id=$2 FOR UPDATE', [id, ctx.company.id])).rows[0];
  if (!cu) throw new UserError('Kunde nicht gefunden.', 404);
  if (cu.anonymized) throw new UserError('Dieser Kunde wurde anonymisiert und kann nicht mehr bearbeitet werden.');
  const note = [cu.note, `${ops.fmtD(new Date())} ${ctx.user.name || ctx.user.email}: ${t}`].filter(Boolean).join('\n');
  if (note.length > 2000) throw new UserError('Das Notizfeld des Kunden ist voll. Bitte im Büro kürzen.', 409);
  await c.query('UPDATE customers SET note=$2, updated_at=now() WHERE id=$1', [cu.id, note]);
  await audit(c, ctx, `Notiz zu Kunde ${cu.no} ergänzt`);
  return { message: 'Notiz gespeichert.' };
}

// ---------- Zeiterfassung ----------
const MAX_SHIFT = 16 * HOUR; // länger offen heißt: Gehen vergessen
const openEntry = async (c, coId, userId) => (await c.query('SELECT * FROM time_entries WHERE company_id=$1 AND user_id=$2 AND ended_at IS NULL', [coId, userId])).rows[0];
const lastEntry = async (c, coId, userId) => (await c.query('SELECT * FROM time_entries WHERE company_id=$1 AND user_id=$2 ORDER BY started_at DESC, created_at DESC LIMIT 1', [coId, userId])).rows[0];
const berlinDay = d => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
const onBreak = e => !!e && e.end_kind === 'pause' && berlinDay(e.ended_at) === berlinDay(new Date());

async function timeState(db, co, user) {
  const e = await lastEntry(db, co.id, user.id);
  const today = berlinDay(new Date());
  const rows = (await db.query(`SELECT * FROM time_entries WHERE company_id=$1 AND user_id=$2 AND started_at > now() - interval '40 hours' ORDER BY started_at`, [co.id, user.id])).rows;
  const day = summarize(rows).find(d => d.day === today);
  const open = e && !e.ended_at;
  return {
    state: open ? 'arbeit' : onBreak(e) ? 'pause' : 'frei',
    since: open ? e.started_at : onBreak(e) ? e.ended_at : null,
    forgotten: open && Date.now() - new Date(e.started_at) > MAX_SHIFT ? { id: e.id, started_at: e.started_at } : null,
    workedMs: day ? day.workMs : 0, breakMs: day ? day.breakMs : 0,
  };
}
// Kleine Uhrabweichungen zwischen Handy und Server ausgleichen; größere Widersprüche nicht still zurechtbiegen
function late(limit, at) {
  if (new Date(limit) - at > 5 * 60e3) throw new UserError(`Die Buchung von ${stamp(at)} liegt vor einer schon erfassten Zeit (${stamp(limit)}). Bitte unter „Zeit“ nachtragen.`, 409);
  return new Date(limit);
}
const lockTime = (c, co, userId) => c.query(`SELECT pg_advisory_xact_lock(hashtext('zeit:' || $1::text || $2::text))`, [co.id, userId]);
async function clock(c, ctx, action, at = new Date(), via = '') {
  const co = ctx.company, u = ctx.user;
  await lockTime(c, co, u.id);
  const open = await openEntry(c, co.id, u.id);
  if (action === 'in') {
    if (open) return { repeated: true, message: 'Du bist schon eingestempelt.' };
    const last = await lastEntry(c, co.id, u.id);
    if (last && new Date(last.ended_at) > at) at = late(last.ended_at, at);
    await c.query('INSERT INTO time_entries(company_id, user_id, started_at, start_via) VALUES ($1,$2,$3,$4)', [co.id, u.id, at, via]);
    return { message: onBreak(last) ? 'Pause beendet.' : 'Eingestempelt. Guten Start!' };
  }
  if (!['pause', 'out'].includes(action)) throw new UserError('Unbekannte Buchung.');
  if (open) {
    if (at - new Date(open.started_at) > MAX_SHIFT) throw new UserError('Der letzte Arbeitstag ist noch offen. Bitte zuerst das Ende nachtragen.', 409);
    await c.query('UPDATE time_entries SET ended_at=$3, end_kind=$2, end_via=$4 WHERE id=$1', [open.id, action === 'pause' ? 'pause' : 'ende', new Date(open.started_at) > at ? late(open.started_at, at) : at, via]);
    return { message: action === 'pause' ? 'Pause läuft.' : 'Ausgestempelt. Schönen Feierabend!' };
  }
  const last = await lastEntry(c, co.id, u.id);
  if (onBreak(last)) {
    if (action === 'pause') return { repeated: true, message: 'Die Pause läuft schon.' };
    await c.query(`UPDATE time_entries SET end_kind='ende' WHERE id=$1`, [last.id]);
    return { message: 'Ausgestempelt. Schönen Feierabend!' };
  }
  throw new UserError('Du bist nicht eingestempelt.', 409);
}

// Abschnitte zu Tagen zusammenfassen; Hinweise nach ArbZG (§ 3 Höchstdauer, § 4 Pausen: nur Unterbrechungen ab 15 Minuten zählen)
function summarize(rows, now = Date.now()) {
  const days = new Map();
  let prev = null;
  for (const e of rows) {
    const k = berlinDay(e.started_at), s = +new Date(e.started_at), t = e.ended_at ? +new Date(e.ended_at) : now;
    const d = days.get(k) || days.set(k, { day: k, from: e.started_at, to: null, workMs: 0, breakMs: 0, countedMs: 0, corrected: false, open: false, entries: [] }).get(k);
    if (prev && berlinDay(prev.started_at) === k) { // jede Lücke am selben Tag ist eine Ruhepause
      const gap = s - new Date(prev.ended_at);
      if (gap > 0) { d.breakMs += gap; if (gap >= 15 * 60e3) d.countedMs += gap; }
    }
    d.workMs += Math.max(0, t - s); d.to = e.ended_at; d.open = !e.ended_at; d.corrected = d.corrected || e.corrected; d.entries.push(e);
    prev = e;
  }
  return [...days.values()].map(({ countedMs, ...d }) => {
    const hints = [];
    if (d.workMs > 10 * HOUR) hints.push('Mehr als 10 Stunden gearbeitet');
    const need = d.workMs > 9 * HOUR ? 45 : d.workMs > 6 * HOUR ? 30 : 0;
    if (countedMs < need * 60e3) hints.push(`Weniger als ${need} Minuten Pause`);
    return { ...d, hints };
  });
}
function monthOf(v) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(v || ''));
  if (!m) return berlinDay(new Date()).slice(0, 7);
  if (+m[2] < 1 || +m[2] > 12) throw new UserError('Der Monat ist ungültig.');
  return m[0];
}
const MONTH_SQL = `e.started_at >= ($2 || '-01')::timestamp AT TIME ZONE '${TZ}' AND e.started_at < (($2 || '-01')::timestamp + interval '1 month') AT TIME ZONE '${TZ}'`;
async function timeMonth(db, co, userId, month) {
  const rows = (await db.query(`SELECT e.* FROM time_entries e WHERE e.company_id=$1 AND ${MONTH_SQL} AND e.user_id=$3 ORDER BY e.started_at, e.created_at`, [co.id, month, userId])).rows;
  const days = summarize(rows);
  return { month, days: days.reverse(), workMs: days.reduce((n, d) => n + d.workMs, 0) };
}
async function timeTeam(db, co, month) {
  const users = (await db.query(
    `SELECT u.id, COALESCE(NULLIF(u.name,''), u.email) AS name FROM users u
      WHERE EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.company_id=$1) OR EXISTS (SELECT 1 FROM time_entries e WHERE e.user_id=u.id AND e.company_id=$1 AND ${MONTH_SQL}) ORDER BY 2`, [co.id, month])).rows;
  return Promise.all(users.map(async u => ({ ...u, ...(await timeMonth(db, co, u.id, month)), state: (await timeState(db, co, u)).state })));
}

const stamp = d => new Date(d).toLocaleString('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const span = e => `${stamp(e.started_at)} bis ${e.ended_at ? stamp(e.ended_at) : 'offen'}`;
// Nachtragen, ändern, löschen: nur eigene Zeiten, Inhaber auch die des Teams. Jede Änderung steht mit altem und neuem Wert im Protokoll.
async function saveEntry(c, ctx, isOwner, id, f, remove = false) {
  const co = ctx.company;
  let old = null;
  if (id) {
    old = isUuid(id) && (await c.query('SELECT * FROM time_entries WHERE id=$1 AND company_id=$2', [id, co.id])).rows[0];
    if (!old || (old.user_id !== ctx.user.id && !isOwner)) throw new UserError('Zeiteintrag nicht gefunden.', 404);
  }
  const userId = old ? old.user_id : f.user_id && isOwner ? String(f.user_id) : ctx.user.id;
  if (!old && userId !== ctx.user.id && !(isUuid(userId) && (await c.query('SELECT 1 FROM memberships WHERE user_id=$1 AND company_id=$2', [userId, co.id])).rows.length)) throw new UserError('Person nicht gefunden.', 404);
  await lockTime(c, co, userId);
  const note = str(f.note, 300);
  if (!note) throw new UserError('Bitte kurz den Grund angeben, z. B. „Gehen vergessen“.');
  const who = userId === ctx.user.id ? '' : ` von ${(await c.query('SELECT COALESCE(NULLIF(name,\'\'), email) AS n FROM users WHERE id=$1', [userId])).rows[0].n}`;
  if (remove) {
    await c.query('DELETE FROM time_entries WHERE id=$1', [old.id]);
    await audit(c, ctx, `Zeiteintrag${who} gelöscht: ${span(old)}. Grund: ${note}`);
    return { message: 'Zeiteintrag gelöscht.' };
  }
  const s = new Date(f.started_at), e = new Date(f.ended_at);
  if (!f.started_at || !f.ended_at || isNaN(s) || isNaN(e)) throw new UserError('Bitte Beginn und Ende angeben.');
  if (e <= s) throw new UserError('Das Ende muss nach dem Beginn liegen.');
  if (e > Date.now() + 60e3) throw new UserError('Zeiten in der Zukunft lassen sich nicht eintragen.');
  if (e - s > MAX_SHIFT) throw new UserError('Ein Eintrag darf höchstens 16 Stunden lang sein.');
  const clash = (await c.query(`SELECT * FROM time_entries WHERE company_id=$1 AND user_id=$2 AND ($3::uuid IS NULL OR id<>$3) AND started_at < $5 AND COALESCE(ended_at, 'infinity') > $4 LIMIT 1`, [co.id, userId, old ? old.id : null, s, e])).rows[0];
  if (clash) throw new UserError(`Überschneidet sich mit ${span(clash)}.`, 409);
  if (old) await c.query(`UPDATE time_entries SET started_at=$2, ended_at=$3, end_kind=CASE WHEN end_kind='' THEN 'ende' ELSE end_kind END, corrected=true, note=$4, start_via='', end_via='' WHERE id=$1`, [old.id, s, e, note]);
  else await c.query(`INSERT INTO time_entries(company_id, user_id, started_at, ended_at, end_kind, corrected, note) VALUES ($1,$2,$3,$4,'ende',true,$5)`, [co.id, userId, s, e, note]);
  const neu = span({ started_at: s, ended_at: e });
  await audit(c, ctx, old ? `Zeiteintrag${who} geändert: ${span(old)} → ${neu}. Grund: ${note}` : `Zeiteintrag${who} nachgetragen: ${neu}. Grund: ${note}`);
  return { message: old ? 'Zeit geändert.' : 'Zeit nachgetragen.' };
}
const hm = ms => { const m = Math.round(ms / 60e3); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const hhmm = d => (d ? new Date(d).toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : 'offen');
function timeCsv(people) {
  const rows = [['Person', 'Datum', 'Beginn', 'Ende', 'Pause (Std:Min)', 'Arbeitszeit (Std:Min)', 'Arbeitszeit (dezimal)', 'korrigiert', 'Hinweis', 'Bemerkung', 'Stempelstelle']];
  for (const p of people) for (const d of [...p.days].reverse()) {
    rows.push([p.name, ops.fmtD(d.day + 'T12:00:00Z'), hhmm(d.from), hhmm(d.to), hm(d.breakMs), hm(d.workMs), (d.workMs / HOUR).toFixed(2).replace('.', ','), d.corrected ? 'ja' : '', d.hints.join('; '), d.entries.map(e => e.note).filter(Boolean).join('; '), [...new Set(d.entries.flatMap(e => [e.start_via, e.end_via]).filter(Boolean))].join('; ')]);
  }
  return rows;
}

// ---------- Fotos ----------
const KIND = { beleg: 'Beleg', schaden: 'Schaden', lieferung: 'Lieferung', sonstiges: 'Sonstiges' };
async function addPhoto(c, ctx, f, at = new Date()) {
  const co = ctx.company;
  if (!KIND[f.kind]) throw new UserError('Bitte auswählen, was das Foto zeigt.');
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(f.image || ''));
  const buf = m ? Buffer.from(m[1], 'base64') : null;
  if (!buf || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new UserError('Das Foto konnte nicht gelesen werden.');
  let cu = null, dn = null;
  if (f.customer_id) {
    if (!isUuid(f.customer_id)) throw new UserError('Kunde nicht gefunden.', 404);
    cu = await ops.getCustomer(c, co.id, f.customer_id);
    if (cu.anonymized) throw new UserError('Dieser Kunde wurde anonymisiert.');
  }
  if (f.order_id) dn = (await chain(c, co, f.order_id, true)).dn;
  const a = f.article_id ? await articleOf(c, co, f.article_id) : null;
  const p = (await c.query('INSERT INTO photos(company_id, kind, note, customer_id, delivery_note_id, bytes, created_by, article_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
    [co.id, f.kind, str(f.note, 300), cu ? cu.id : null, dn ? dn.id : null, buf, ctx.user.id, a ? a.id : null, at])).rows[0];
  await audit(c, ctx, `Foto (${KIND[f.kind]}) gespeichert${dn ? ` zu ${dn.no}` : cu ? ` zu ${cu.no}` : a ? ` zu ${a.sku}` : ''}`);
  // Schaden an einer Lieferung oder Ware: Büro sofort informieren
  if (f.kind === 'schaden') await push.notify(c, co.id, { title: 'Schaden gemeldet', body: dn ? dn.no : a ? a.sku : 'Foto ansehen', url: '/app/#fotos', tag: 'schaden', exceptUserId: ctx.user.id });
  return { id: p.id, message: 'Foto gespeichert.' };
}
const photoList = async (db, co) => (await db.query(
  `SELECT p.id, p.kind, p.note, p.created_at, COALESCE(NULLIF(u.name,''), u.email) AS by, cu.name AS customer, dn.no AS dn_no, a.sku
     FROM photos p LEFT JOIN articles a ON a.id=p.article_id LEFT JOIN users u ON u.id=p.created_by LEFT JOIN customers cu ON cu.id=p.customer_id LEFT JOIN delivery_notes dn ON dn.id=p.delivery_note_id
    WHERE p.company_id=$1 ORDER BY p.created_at DESC LIMIT 100`, [co.id])).rows;

// Etiketten zum Ausdrucken: Lagerplätze und Artikel als QR-Code
async function labelPage(db, co) {
  const locs = (await db.query('SELECT code, name FROM locations WHERE company_id=$1 ORDER BY kind, code', [co.id])).rows;
  const arts = (await db.query('SELECT sku AS code, name FROM articles WHERE company_id=$1 ORDER BY sku', [co.id])).rows;
  const cell = async x => `<div class="l">${await QR.toString(x.code, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })}<div><b>${escH(x.code)}</b><span>${escH(x.name)}</span></div></div>`;
  const part = async (t, list) => (list.length ? `<h2>${t}</h2><div class="g">${(await Promise.all(list.map(cell))).join('')}</div>` : '');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Etiketten · ${escH(co.name)}</title><style>
  body{font:14px system-ui,sans-serif;margin:24px;color:#14171c;background:#fff}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 8px}p{color:#5b6472;margin:0}
  .g{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}.l{display:flex;gap:10px;align-items:center;border:1px solid #d3d8df;border-radius:6px;padding:8px;break-inside:avoid}
  .l svg{width:84px;height:84px;flex:none}.l b{display:block;font-size:19px;overflow-wrap:anywhere}.l span{color:#5b6472}@media print{.no{display:none}body{margin:0}}</style></head><body>
  <div class="no"><h1>Etiketten für ${escH(co.name)}</h1><p>Über die Druckfunktion des Browsers drucken, ausschneiden und an Regal oder Karton kleben. Die Handy-App liest die Codes.</p></div>
  ${await part('Lagerplätze', locs)}${await part('Artikel', arts)}${!locs.length && !arts.length ? '<p>Noch keine Lagerplätze oder Artikel angelegt.</p>' : ''}</body></html>`;
}

// ---------- Buchungen aus der App ----------
// Alle Buchungen laufen über eine Stelle, mit Schlüssel und Zeitpunkt. So lassen sie sich ohne Internet sammeln und später
// in derselben Reihenfolge nachreichen; doppelt Angekommenes wird erkannt.
async function chain(c, co, orderId, needDn = false) {
  if (!isUuid(orderId)) throw new UserError('Auftrag nicht gefunden.', 404);
  const d = await ops.getDoc(c, co.id, orderId);
  const pick = (await c.query('SELECT * FROM picks WHERE order_id=$1', [d.id])).rows[0] || null;
  const dn = pick ? (await c.query('SELECT * FROM delivery_notes WHERE pick_id=$1', [pick.id])).rows[0] || null : null;
  if (needDn && !dn) throw new UserError(`Zu ${d.no} gibt es noch keinen Lieferschein.`, 409);
  return { d, pick, dn };
}
const needPick = (d, pick) => { if (!pick) throw new UserError(`Für ${d.no} ist noch keine Ware zugeteilt.`, 409); };
const checkId = (id, what) => { if (!isUuid(id)) throw new UserError(`${what} nicht gefunden.`, 404); return id; };

async function sign(c, ctx, dn, role, name, dataUrl, at) {
  if (!dataUrl) return;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  const buf = m ? Buffer.from(m[1], 'base64') : null;
  if (!buf || buf.length > 300e3 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new UserError('Die Unterschrift konnte nicht gelesen werden.');
  await c.query('INSERT INTO signatures(delivery_note_id, company_id, role, name, png, signed_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', [dn.id, ctx.company.id, role, str(name, 120), buf, at, ctx.user.id]);
  await audit(c, ctx, `Unterschrift ${role === 'fahrer' ? 'des Fahrers' : 'des Empfängers'} zu ${dn.no} gespeichert`);
}
// Bei nachgereichten Buchungen zählt der Zeitpunkt am Handy
const setTime = (c, table, col, id, at, min) => c.query(`UPDATE ${table} SET ${col}=GREATEST($2::timestamptz, $3::timestamptz) WHERE id=$1`, [id, at, min]);

const CMDS = {
  ...X.CMDS,
  // Mit Adresse einer Stempelstelle (NFC-Chip oder QR) steht deren Name am Zeiteintrag
  clock: async (c, ctx, b, at) => clock(c, ctx, b.action, at, b.point ? (await X.pointOf(c, ctx.company, b.point)).name : ''),
  note: (c, ctx, b) => addNote(c, ctx, b.customer_id, b.text),
  photo: (c, ctx, b, at) => addPhoto(c, ctx, b, at),
  barcode: (c, ctx, b) => assignBarcode(c, ctx, b.article_id, b.code),
  customer: async (c, ctx, b) => { const { customer: cu } = await ops.createCustomer(c, ctx, b); return { id: cu.id, message: `${cu.name} ist als ${cu.no} angelegt.` }; },
  order: async (c, ctx, b, at, key) => { const r = await ops.createOrder(c, ctx, { ...b, customerId: checkId(b.customerId, 'Kunde'), request_key: key }); return { id: r.order.id, repeated: r.repeated, message: r.message }; },
  receive: async (c, ctx, b) => {
    const s = await myStaff(c, ctx);
    const r = await L.receive(c, ctx, checkId(b.po_id, 'Einkaufsbestellung'), { ...b, location_id: checkId(b.location_id, 'Lagerplatz'), staff_id: s.id });
    // Zwei Personen zählen dieselbe Lieferung: nicht still schlucken
    if (r.repeated && r.receipt.qty_units !== Number(b.qty_units)) throw new UserError(`${r.receipt.no} ist schon mit ${r.receipt.qty_units} gebucht, du hast ${b.qty_units} gezählt. Bitte mit dem Büro klären.`, 409);
    return { repeated: r.repeated, message: r.message };
  },
  allocate: async (c, ctx, b) => {
    const { d } = await chain(c, ctx.company, b.order_id);
    const to = b.to_loc ? checkId(b.to_loc, 'Versandplatz') : ((await c.query(`SELECT id FROM locations WHERE company_id=$1 AND kind='versand' ORDER BY code LIMIT 1`, [ctx.company.id])).rows[0] || {}).id;
    if (!to) throw new UserError('Es gibt noch keinen Bereitstellplatz für den Versand. Bitte im Büro anlegen.');
    const r = await L.allocate(c, ctx, d.id, { to_loc: to });
    return { repeated: r.repeated, message: r.message };
  },
  pick: async (c, ctx, b, at) => {
    const { d, pick } = await chain(c, ctx.company, b.order_id); needPick(d, pick);
    const lines = await L.pickLines(c, ctx.company.id, pick.id);
    if (pick.status === 'offen' && lines.map(l => l.id).sort().join() !== [...(Array.isArray(b.line_ids) ? b.line_ids : [])].sort().join()) throw new UserError(`Die Entnahme zu ${d.no} wurde inzwischen geändert. Bitte neu laden und noch einmal prüfen.`, 409);
    const s = await myStaff(c, ctx), r = await L.confirmPick(c, ctx, pick.id, { staff_id: s.id, qty_units: pick.qty_units });
    if (!r.repeated) await setTime(c, 'picks', 'picked_at', pick.id, at, pick.created_at);
    return { repeated: r.repeated, message: r.message };
  },
  deliveryNote: async (c, ctx, b) => {
    const { d, pick } = await chain(c, ctx.company, b.order_id); needPick(d, pick);
    const s = await myStaff(c, ctx), r = await L.createDeliveryNote(c, ctx, pick.id, { staff_id: s.id });
    return { repeated: r.repeated, message: r.message };
  },
  handover: async (c, ctx, b, at) => {
    const { pick, dn } = await chain(c, ctx.company, b.order_id, true), s = await myStaff(c, ctx);
    const r = await L.handOver(c, ctx, dn.id, { driver: b.driver, carrier: b.carrier, tour: b.tour, packages: b.packages, staff_id: s.id });
    if (!r.repeated) { await sign(c, ctx, dn, 'fahrer', b.driver, b.signature, at); await setTime(c, 'delivery_notes', 'handed_at', dn.id, at, pick.picked_at); }
    return { repeated: r.repeated, message: r.message };
  },
  delivered: async (c, ctx, b, at) => {
    const { d, dn } = await chain(c, ctx.company, b.order_id, true);
    const r = await L.confirmDelivery(c, ctx, dn.id, { received_by: b.received_by, lines: b.lines, note: b.note }, at);
    if (!r.repeated) {
      await sign(c, ctx, dn, 'empfaenger', b.received_by, b.signature, at);
      if (r.deviation) await push.notify(c, ctx.company.id, { title: 'Abweichung bei einer Lieferung', body: d.no, url: `/app/#auftrag/${d.id}`, tag: 'abweichung', exceptUserId: ctx.user.id });
    }
    return { repeated: r.repeated, message: r.message };
  },
  // Fahrer lädt seine Tour und fährt los: eine Unterschrift für alle Lieferscheine
  tourStart: async (c, ctx, b, at) => {
    const t = (await T.forDriver(c, ctx.company, ctx.user.id)).find(x => x.id === b.tour_id);
    if (!t) throw new UserError('Diese Tour ist nicht für dich freigegeben. Bitte im Büro nachfragen.', 404);
    const s = await myStaff(c, ctx);
    return T.start(c, ctx, t.id, { orders: b.orders, staff_id: s.id, at, each: async (dn, o) => {
      await sign(c, ctx, dn, 'fahrer', t.driver, b.signature, at);
      await c.query('UPDATE delivery_notes dn SET handed_at=GREATEST($2::timestamptz, p.picked_at) FROM picks p WHERE dn.id=$1 AND p.id=dn.pick_id', [dn.id, at]);
    } });
  },
  tourFail: (c, ctx, b, at) => T.fail(c, ctx, b.order_id, b.note, at, ctx.user.id),
  clear: async (c, ctx, b) => { const { dn } = await chain(c, ctx.company, b.order_id, true); const r = await L.clearDeviation(c, ctx, dn.id, { note: b.note }); return { repeated: r.repeated, message: r.message }; },
};

async function run(c, ctx, f) {
  const cmd = Object.hasOwn(CMDS, f.type) ? CMDS[f.type] : null, co = ctx.company, u = ctx.user;
  if (!cmd || !isUuid(f.key)) throw new UserError('Unbekannte Buchung.');
  // Gesammelte Buchungen gehören zu der Person und Firma, unter der sie erfasst wurden
  if (f.company_id !== co.id || f.user_id !== u.id) throw new UserError('Diese Buchung gehört zu einer anderen Anmeldung.', 409);
  const at = new Date(f.at), age = Date.now() - at;
  if (isNaN(at) || age < -5 * 60e3) throw new UserError('Die Uhr des Handys geht falsch. Bitte Datum und Uhrzeit prüfen.');
  if (age > 14 * 864e5) throw new UserError('Die Buchung ist älter als 14 Tage. Bitte im Büro nachtragen.');
  const when = age < 0 ? new Date() : at;
  const fresh = (await c.query('INSERT INTO app_requests(company_id, user_id, key) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [co.id, u.id, f.key])).rowCount;
  if (!fresh) return (await c.query('SELECT response FROM app_requests WHERE company_id=$1 AND user_id=$2 AND key=$3', [co.id, u.id, f.key])).rows[0].response;
  const out = (await cmd(c, ctx, f.body || {}, when, f.key)) || {};
  if (age > 2 * 60e3) await audit(c, ctx, `Handy-App: Buchung von ${stamp(at)} nachgereicht (ohne Internet erfasst): ${out.message || f.type}`);
  await c.query('UPDATE app_requests SET response=$4 WHERE company_id=$1 AND user_id=$2 AND key=$3', [co.id, u.id, f.key, JSON.stringify(out)]);
  return out;
}

// Was das Handy ohne Internet braucht: offene Aufträge mit Entnahmezeilen, Bestände, Barcodes. Kundendaten nur zu offenen Lieferungen.
async function snapshot(db, co, user) {
  const ids = (await db.query(`SELECT d.id FROM documents d JOIN picks p ON p.order_id=d.id LEFT JOIN delivery_notes dn ON dn.pick_id=p.id
     WHERE d.company_id=$1 AND d.type='Auftrag' AND d.status='in Arbeit' AND dn.delivered_at IS NULL
     ORDER BY EXISTS (SELECT 1 FROM tour_orders x JOIN tours t ON t.id=x.tour_id WHERE x.order_id=d.id AND x.failed_at IS NULL AND t.driver_id=$2 AND t.status='freigegeben') DESC, d.date LIMIT 60`, [co.id, user.id])).rows;
  const orders = [];
  for (const { id } of ids) orders.push(await orderView(db, co, id));
  const [lots, codes] = await Promise.all([L.lots(db, co.id), db.query('SELECT code, article_id FROM article_barcodes WHERE company_id=$1', [co.id])]);
  return { orders, lots: lots.filter(l => l.qty > 0), barcodes: codes.rows };
}

// ---------- Routen ----------
function mount(app, { db, wrap, requireAuth, requireCompany, requireOwner, ctxOf, pageCompany, stockTx, flushOutbox }) {
  const guard = [requireAuth, requireCompany];
  const get = (path, fn) => app.get('/api/app' + path, ...guard, wrap(async (req, res) => res.json(await fn(req))));
  const act = (method, path, fn) => app[method]('/api/app' + path, ...guard, wrap(async (req, res) => res.json(await db.tx(c => fn(c, ctxOf(req), req.body || {}, req)))));
  const owner = req => ['owner', 'admin'].includes(req.role);

  get('/home', async req => ({ company: { id: req.company.id, name: req.company.name, is_demo: req.company.is_demo }, role: req.role, user: { id: req.user.id, name: req.user.name || req.user.email, email: req.user.email }, ...(await home(db.pool, req.company, req.user)), ...(await X.homeExtras(db.pool, req.company, req.user)) }));
  get('/scan', req => scan(db.pool, req.company, req.query.code));
  get('/search', req => search(db.pool, req.company, req.query.q));
  get('/articles/:id', req => articleView(db.pool, req.company, req.params.id));
  get('/locations/:id', req => locationView(db.pool, req.company, req.params.id));
  get('/orders/:id', req => orderView(db.pool, req.company, req.params.id));
  get('/customers/:id', req => customerView(db.pool, req.company, req.params.id));
  get('/snapshot', req => snapshot(db.pool, req.company, req.user));
  act('delete', '/articles/:id/barcodes/:code', (c, ctx, b, req) => removeBarcode(c, ctx, req.params.id, req.params.code));
  app.post('/api/app/do', ...guard, wrap(async (req, res) => {
    // wie im Büro: Nachbestellung prüfen, und eine Zustellung kann die Rechnung auslösen
    const r = await stockTx(req, (c, ctx) => run(c, ctx, req.body || {}));
    flushOutbox().catch(() => {});
    res.json(r);
    push.flush().catch(e => console.error('[push]', e.message));
  }));

  get('/time', req => {
    const u = req.query.user && owner(req) ? String(req.query.user) : req.user.id;
    if (!isUuid(u)) throw new UserError('Person nicht gefunden.', 404);
    return timeMonth(db.pool, req.company, u, monthOf(req.query.month));
  });
  act('post', '/time/entries', (c, ctx, b, req) => saveEntry(c, ctx, owner(req), null, b));
  act('put', '/time/entries/:id', (c, ctx, b, req) => saveEntry(c, ctx, owner(req), req.params.id, b));
  act('delete', '/time/entries/:id', (c, ctx, b, req) => saveEntry(c, ctx, owner(req), req.params.id, b, true));
  app.get('/api/app/time/team', ...guard, requireOwner, wrap(async (req, res) => {
    res.json({ people: (await timeTeam(db.pool, req.company, monthOf(req.query.month))).map(({ days, ...p }) => ({ ...p, days: days.length, hints: days.filter(d => d.hints.length).length })) });
  }));
  app.get('/api/app/time/team.csv', ...guard, requireOwner, wrap(async (req, res) => {
    const month = monthOf(req.query.month), rows = timeCsv(await timeTeam(db.pool, req.company, month));
    await db.tx(c => audit(c, ctxOf(req), `Arbeitszeiten ${month} heruntergeladen`));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="Arbeitszeiten-${month}.csv"` }).send(toCsv(rows));
  }));

  get('/push', async () => ({ publicKey: (await push.keys()).publicKey }));
  app.post('/api/app/push', ...guard, wrap(async (req, res) => {
    if (!await push.subscribe({ user: req.user, company: req.company, host: req.hostname }, req.body)) throw new UserError('Dieser Browser wird für Push-Nachrichten nicht unterstützt.');
    res.json({ message: 'Push-Nachrichten sind eingeschaltet.' });
  }));
  app.post('/api/app/push/off', ...guard, wrap(async (req, res) => { await push.unsubscribe(req.user.id, req.body.endpoint); res.json({ message: 'Push-Nachrichten sind ausgeschaltet.' }); }));

  get('/photos', async req => ({ photos: await photoList(db.pool, req.company) }));
  app.get('/api/app/photos/:id', ...guard, wrap(async (req, res) => {
    const p = isUuid(req.params.id) && (await db.q('SELECT bytes FROM photos WHERE id=$1 AND company_id=$2', [req.params.id, req.company.id])).rows[0];
    if (!p) throw new UserError('Foto nicht gefunden.', 404);
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' }).send(p.bytes);
  }));
  act('delete', '/photos/:id', async (c, ctx, b, req) => {
    const r = isUuid(req.params.id) && await c.query('DELETE FROM photos WHERE id=$1 AND company_id=$2 AND ($3 OR created_by=$4) RETURNING kind', [req.params.id, ctx.company.id, owner(req), ctx.user.id]);
    if (!r || !r.rowCount) throw new UserError('Das Foto darf nur löschen, wer es aufgenommen hat, oder der Inhaber.', 403);
    await audit(c, ctx, `Foto (${KIND[r.rows[0].kind]}) gelöscht`);
    return { message: 'Foto gelöscht.' };
  });

  X.mount(app, { db, wrap, guard, get, act, owner, requireOwner, pageCompany });

  app.get('/etiketten', wrap(async (req, res) => {
    const co = await pageCompany(req, res);
    if (co) res.type('html').send(await labelPage(db.pool, co));
  }));
}

const cleanup = async db => { await db.q(`DELETE FROM app_requests WHERE created_at < now() - interval '60 days'`); await X.cleanup(db); };

module.exports = { mount, cleanup, jsonLimit: express.json({ limit: '4mb' }), parseCode, normCode, summarize };
