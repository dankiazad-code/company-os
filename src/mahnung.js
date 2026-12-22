'use strict';
// Zahlungen und Mahnwesen. Stufe 1 (Zahlungserinnerung) geht per E-Mail von selbst raus,
// jede Mahnung danach erst nach Freigabe durch einen Menschen.
const ops = require('./ops');
const { queueMail } = require('./mail');
const { UserError, DAY, r2, eur, fmtD, log, audit } = ops;

const LEVELS = ['', 'Zahlungserinnerung', '1. Mahnung', '2. Mahnung'];
const GAP = 7; // Mindestabstand zwischen zwei Stufen und neue Zahlungsfrist, in Tagen
// Kalendertag in Deutschland als laufende Nummer
const dayNo = d => Date.parse(new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })) / DAY;
const openOf = d => Math.max(0, r2(d.gross - d.paid));
const canMail = cu => !!cu.email && !cu.anonymized;

// Nächste fällige Mahnstufe oder 0
function nextLevel(co, d, now = new Date()) {
  if (d.type !== 'Rechnung' || d.status !== 'offen' || !d.due || d.dun_hold || openOf(d) <= 0 || d.reminded >= 3) return 0;
  const level = d.reminded + 1;
  if (dayNo(now) - dayNo(d.due) < co['dun_days' + level]) return 0;
  if (d.dun_at && dayNo(now) - dayNo(d.dun_at) < GAP) return 0;
  return level;
}

async function lastDunning(c, docId) {
  return (await c.query('SELECT * FROM dunnings WHERE document_id=$1 ORDER BY level DESC LIMIT 1', [docId])).rows[0] || null;
}

// Beträge einer Stufe. Gebühren sammeln sich an, Zinsen werden immer ab Fälligkeit neu gerechnet.
function figures(co, d, level, last, now) {
  const open = openOf(d);
  return {
    level, open,
    fee: r2((last ? last.fee : 0) + (level > 1 ? co['dun_fee' + level] : 0)),
    interest: level > 1 ? r2(open * co.dun_interest / 100 * Math.max(0, dayNo(now) - dayNo(d.due)) / 365) : 0,
    pay_until: new Date(now.getTime() + GAP * DAY), created_at: now,
  };
}
const totalOf = x => r2(x.open + x.fee + x.interest);

const INTRO = {
  1: d => `sicher ist es Ihrer Aufmerksamkeit entgangen: Unsere Rechnung ${d.no} vom ${fmtD(d.date)} war am ${fmtD(d.due)} fällig. Ein Betrag ist noch offen.`,
  2: d => `zu unserer Rechnung ${d.no} vom ${fmtD(d.date)}, fällig am ${fmtD(d.due)}, haben wir trotz unserer Zahlungserinnerung noch keinen vollständigen Zahlungseingang festgestellt.`,
  3: d => `unsere Rechnung ${d.no} vom ${fmtD(d.date)}, fällig am ${fmtD(d.due)}, ist trotz Zahlungserinnerung und 1. Mahnung weiterhin nicht vollständig bezahlt. Dies ist unsere letzte Mahnung.`,
};
// Text für E-Mail und Brief
function text(co, d, cu, x) {
  const rows = [['Offener Rechnungsbetrag', x.open], ...(x.fee > 0 ? [['Mahngebühren', x.fee]] : []), ...(x.interest > 0 ? [['Verzugszinsen', x.interest]] : [])];
  if (rows.length > 1) rows.push(['Zu zahlen', totalOf(x)]);
  return {
    title: LEVELS[x.level], subject: `${LEVELS[x.level]} zu Rechnung ${d.no}`,
    greeting: `Guten Tag${cu.contact ? ' ' + cu.contact : ''},`, intro: INTRO[x.level](d), rows,
    pay: `Bitte überweisen Sie ${eur(totalOf(x))} bis zum ${fmtD(x.pay_until)}${co.iban ? ` auf das Konto ${co.iban}${co.bank ? ' (' + co.bank + ')' : ''}` : ''}, Verwendungszweck ${d.no}.`,
    outro: 'Falls Sie bereits gezahlt haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.',
  };
}
const mailBody = t => [t.greeting, '', t.intro, '', ...t.rows.map(([k, v]) => `${k}: ${eur(v)}`), '', t.pay, '', t.outro].join('\n');

// Stufe auslösen: festhalten, E-Mail in den Postausgang legen, protokollieren
async function issue(c, ctx, d, cu, level, now, human) {
  const co = ctx.company, x = figures(co, d, level, await lastDunning(c, d.id), now), t = text(co, d, cu, x);
  const mail = canMail(cu) ? await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: d.id, flow: 7, subject: t.subject, body: mailBody(t) }) : null;
  const row = (await c.query(
    `INSERT INTO dunnings(company_id, document_id, level, open, fee, interest, pay_until, mailed, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [co.id, d.id, level, x.open, x.fee, x.interest, x.pay_until, !!mail, human && ctx.user ? ctx.user.id : null, now])).rows[0];
  await c.query('UPDATE documents SET reminded=$2, dun_at=$3 WHERE id=$1', [d.id, level, now]);
  const how = !mail ? 'bitte drucken und per Post schicken (keine E-Mail hinterlegt)' : mail.status === 'wartet' ? 'geht per E-Mail raus' : 'liegt im Postausgang';
  await log(c, ctx, 7, `${t.title} zu ${d.no} an ${cu.name} über ${eur(totalOf(x))}: ${how}`, human);
  return { row, how, title: t.title };
}

// Hintergrund: fällige Zahlungserinnerungen. Kunden ohne E-Mail warten im Cockpit auf einen Brief.
async function runReminders(c, ctx, now) {
  const { rows } = await c.query(`SELECT * FROM documents WHERE company_id=$1 AND type='Rechnung' AND status='offen' AND reminded=0 AND NOT dun_hold AND due < $2 ORDER BY no FOR UPDATE`, [ctx.company.id, now]);
  let n = 0;
  for (const d of rows) {
    if (nextLevel(ctx.company, d, now) !== 1) continue;
    const cu = await ops.getCustomer(c, ctx.company.id, d.customer_id);
    if (!canMail(cu)) continue;
    await issue(c, ctx, d, cu, 1, now, false);
    n++;
  }
  return n;
}

// Vorschau der nächsten Stufe für die Freigabe
async function preview(c, ctx, id) {
  const co = ctx.company, d = await ops.getDoc(c, co.id, id), cu = await ops.getCustomer(c, co.id, d.customer_id), now = new Date();
  const level = nextLevel(co, d, now);
  if (!level) throw new UserError('Für diese Rechnung ist gerade keine Mahnstufe fällig.', 409);
  const last = await lastDunning(c, d.id), t = text(co, d, cu, figures(co, d, level, last, now));
  // Eine Stufe, deren E-Mail nie rausging, hat der Kunde nicht gesehen
  const prev = d.reminded ? (await c.query(`SELECT status FROM outbox WHERE document_id=$1 AND flow=7 ORDER BY created_at DESC LIMIT 1`, [d.id])).rows[0] : null;
  return { level, title: t.title, subject: t.subject, body: mailBody(t), to: canMail(cu) ? cu.email : '',
    warning: prev && prev.status !== 'gesendet' ? `Die E-Mail zur ${LEVELS[d.reminded]} wurde laut Postausgang noch nicht versendet.` : '' };
}

// Freigabe. level kommt aus der Vorschau, damit nie eine andere Stufe rausgeht als angezeigt.
async function approve(c, ctx, d, cu, level) {
  const next = nextLevel(ctx.company, d);
  if (!next || (level && Number(level) !== next)) throw new UserError('Für diese Rechnung ist diese Mahnstufe nicht fällig. Bitte Seite neu laden.', 409);
  const r = await issue(c, ctx, d, cu, next, new Date(), true);
  await audit(c, ctx, `${r.title} zu ${d.no} freigegeben`);
  return { message: `${r.title} zu ${d.no}: ${r.how}.`, dunningId: r.row.id };
}

async function setHold(c, ctx, id, f) {
  const d = await ops.getDoc(c, ctx.company.id, id, true);
  if (d.type !== 'Rechnung' || d.status !== 'offen') throw new UserError('Ein Mahnstopp geht nur bei offenen Rechnungen.', 409);
  const hold = !!f.hold, note = hold ? ops.str(f.note, 300) : '';
  if (hold && !note) throw new UserError('Bitte kurz den Grund für den Mahnstopp eintragen.');
  await c.query('UPDATE documents SET dun_hold=$2, dun_hold_note=$3 WHERE id=$1', [id, hold, note]);
  await audit(c, ctx, `Mahnstopp zu ${d.no} ${hold ? 'gesetzt' : 'aufgehoben'}`);
  return { message: hold ? `${d.no} wird nicht mehr gemahnt.` : `Mahnstopp zu ${d.no} ist aufgehoben.` };
}

// ---------- Zahlungen ----------
// d ist gesperrt. amount leer = alles Offene, date leer = heute
async function bookPayment(c, ctx, d, cu, { amount, date } = {}) {
  const co = ctx.company;
  if (d.type !== 'Rechnung' || d.status !== 'offen') throw new UserError('Diese Rechnung ist nicht offen. Bitte Seite neu laden.', 409);
  const open = openOf(d), last = await lastDunning(c, d.id);
  const sum = amount === undefined || amount === null || amount === '' ? open : r2(amount);
  if (!(sum > 0) && open > 0) throw new UserError('Bitte einen Betrag größer als 0 eingeben.');
  const max = r2(open + (last ? last.fee + last.interest : 0));
  if (sum > max) throw new UserError(`Der Betrag ist höher als der offene Betrag (${eur(max)}).`);
  let at = new Date();
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError('Das Zahlungsdatum ist ungültig.');
    const day = Date.parse(date) / DAY;
    if (day > dayNo(at)) throw new UserError('Das Zahlungsdatum liegt in der Zukunft.');
    if (day < dayNo(d.date)) throw new UserError('Das Zahlungsdatum liegt vor dem Rechnungsdatum.');
    if (day < dayNo(at)) at = new Date(`${date}T12:00:00Z`);
  }
  await c.query('INSERT INTO payments(company_id, document_id, amount, paid_at, created_by) VALUES ($1,$2,$3,$4,$5)', [co.id, d.id, sum, at, ctx.user ? ctx.user.id : null]);
  const paid = r2(d.paid + sum), done = paid >= d.gross;
  await c.query(`UPDATE documents SET paid=$2, status=$3, paid_at=$4 WHERE id=$1`, [d.id, paid, done ? 'bezahlt' : 'offen', done ? at : null]);
  await audit(c, ctx, `Zahlung ${eur(sum)} zu ${d.no} gebucht`);
  if (!done) {
    const rest = r2(d.gross - paid);
    await log(c, ctx, 6, `Teilzahlung ${eur(sum)} von ${cu.name} zu ${d.no} gebucht, offen sind noch ${eur(rest)}`, true);
    return `Teilzahlung gebucht. Offen sind noch ${eur(rest)}.`;
  }
  await log(c, ctx, 6, `Zahlung ${eur(sum)} von ${cu.name} gebucht, ${d.no} bezahlt`, true);
  if (await ops.flowOn(c, co.id, 8) && canMail(cu)) {
    const link = co.review_url ? `\n\nWenn Sie zufrieden waren, freuen wir uns sehr über eine kurze Bewertung:\n${co.review_url}` : '';
    await queueMail(c, co, { to: cu.email, customerId: cu.id, documentId: d.id, flow: 8,
      subject: `Vielen Dank, ${cu.contact || cu.name}`,
      body: `Guten Tag${cu.contact ? ' ' + cu.contact : ''},\n\nIhre Zahlung zu ${d.no} ist eingegangen. Vielen Dank für Ihr Vertrauen.${link}` });
    await log(c, ctx, 8, `Dankes-E-Mail${co.review_url ? ' mit Bewertungslink' : ''} an ${cu.name} erstellt`);
    return 'Bezahlt. Die Dankes-E-Mail ist erstellt.';
  }
  return 'Zahlung gebucht.';
}

// Falsch gebuchte Zahlung zurücknehmen; die Rechnung ist danach wieder offen
async function removePayment(c, ctx, id) {
  const p = (await c.query('SELECT * FROM payments WHERE id=$1 AND company_id=$2', [id, ctx.company.id])).rows[0];
  if (!p) throw new UserError('Zahlung nicht gefunden.', 404);
  const d = await ops.getDoc(c, ctx.company.id, p.document_id, true);
  if (!['offen', 'bezahlt'].includes(d.status)) throw new UserError(`${d.no} ist storniert. Die Zahlung bleibt als Nachweis stehen.`, 409);
  if (!(await c.query('DELETE FROM payments WHERE id=$1', [id])).rowCount) throw new UserError('Zahlung nicht gefunden.', 404);
  const paid = r2(d.paid - p.amount), open = paid < d.gross;
  await c.query(`UPDATE documents SET paid=$2, status=$3, paid_at=CASE WHEN $4 THEN NULL ELSE paid_at END WHERE id=$1`, [d.id, paid, open ? 'offen' : 'bezahlt', open]);
  await audit(c, ctx, `Zahlung ${eur(p.amount)} zu ${d.no} zurückgenommen`);
  await log(c, ctx, 6, `Zahlung ${eur(p.amount)} zu ${d.no} zurückgenommen`, true);
  return { message: `Zahlung zurückgenommen. ${d.no} ist ${open ? 'wieder offen' : 'weiter bezahlt'}.` };
}

// ---------- Einstellungen ----------
async function saveSettings(c, ctx, f) {
  const int = (k, label, min, max) => { const n = Number(f[k]); if (f[k] === '' || f[k] === null || !Number.isInteger(n) || n < min || n > max) throw new UserError(`${label}: bitte eine ganze Zahl von ${min} bis ${max} eingeben.`); return n; };
  const dec = (k, label, max) => { const n = Number(f[k]); if (!(n >= 0 && n <= max)) throw new UserError(`${label}: bitte eine Zahl von 0 bis ${max} eingeben.`); return r2(n); };
  const v = [int('pay_days', 'Zahlungsziel', 0, 180), int('dun_days1', 'Zahlungserinnerung', 1, 365), int('dun_days2', '1. Mahnung', 1, 365), int('dun_days3', '2. Mahnung', 1, 365),
    dec('dun_fee2', 'Gebühr 1. Mahnung', 1000), dec('dun_fee3', 'Gebühr 2. Mahnung', 1000), dec('dun_interest', 'Verzugszinsen', 30)];
  if (!(v[1] < v[2] && v[2] < v[3])) throw new UserError('Jede Mahnstufe muss später kommen als die vorige.');
  await c.query('UPDATE companies SET pay_days=$2, dun_days1=$3, dun_days2=$4, dun_days3=$5, dun_fee2=$6, dun_fee3=$7, dun_interest=$8 WHERE id=$1', [ctx.company.id, ...v]);
  await audit(c, ctx, 'Zahlungsziel und Mahnstufen geändert');
  return { message: 'Zahlungsziel und Mahnstufen gespeichert.' };
}

// Zahlungen, Mahnungen und nächste Stufe an die Belege hängen
async function attach(db, co, docs, on) {
  const [pay, dun] = await Promise.all([
    db.query('SELECT id, document_id, amount, paid_at FROM payments WHERE company_id=$1 ORDER BY paid_at, created_at', [co.id]),
    db.query('SELECT id, document_id, level, open, fee, interest, mailed, created_at FROM dunnings WHERE company_id=$1 ORDER BY level', [co.id])]);
  const by = new Map(docs.filter(d => d.type === 'Rechnung').map(d => [d.id, Object.assign(d, { payments: [], dunnings: [], dun_next: on ? nextLevel(co, d) : 0 })]));
  for (const p of pay.rows) by.get(p.document_id)?.payments.push(p);
  for (const x of dun.rows) by.get(x.document_id)?.dunnings.push(x);
}

module.exports = { LEVELS, nextLevel, runReminders, preview, approve, setHold, bookPayment, removePayment, saveSettings, attach, text };
