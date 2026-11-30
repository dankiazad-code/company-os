'use strict';
// E-Mail: alles geht über den Postausgang (Tabelle outbox).
// Ist ein Mailserver eingerichtet (SMTP_HOST), verschickt der Hintergrunddienst die Mails wirklich.
// Ohne Mailserver bleibt die Mail mit Status "ohne_versand" sichtbar und kann von Hand verschickt werden.
const nodemailer = require('nodemailer');
const { q } = require('./db');

let transport = null;
function mailConfigured() { return !!process.env.SMTP_HOST; }
function getTransport() {
  if (!mailConfigured()) return null;
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE || '') === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Legt eine Mail im Postausgang an. c = DB-Client (Transaktion).
async function queueMail(c, company, { to, subject, body, customerId = null, documentId = null, flow = null }) {
  if (!to || !EMAIL_RE.test(to)) return null;
  const status = company.is_demo || !mailConfigured() ? 'ohne_versand' : 'wartet';
  const sig = `\n\nViele Grüße\n${company.name}${company.phone ? '\nTel. ' + company.phone : ''}${company.email ? '\n' + company.email : ''}`;
  const r = await c.query(
    `INSERT INTO outbox(company_id, customer_id, document_id, flow, to_addr, subject, body, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, status`,
    [company.id, customerId, documentId, flow, to, subject, body + sig, status]);
  return r.rows[0];
}

// Hintergrund: wartende Mails verschicken.
let sending = false;
async function flushOutbox() {
  const t = getTransport();
  if (!t || sending) return;
  sending = true;
  try {
    const { rows } = await q(
      `SELECT o.*, co.name AS company_name, co.email AS company_email
         FROM outbox o JOIN companies co ON co.id = o.company_id
        WHERE o.status = 'wartet' AND o.attempts < 5 ORDER BY o.created_at LIMIT 20`);
    for (const m of rows) {
      try {
        await t.sendMail({
          from: { name: m.company_name, address: process.env.SMTP_FROM || process.env.SMTP_USER },
          replyTo: m.company_email || undefined,
          to: m.to_addr, subject: m.subject, text: m.body,
        });
        await q(`UPDATE outbox SET status='gesendet', sent_at=now(), attempts=attempts+1, error=NULL WHERE id=$1`, [m.id]);
      } catch (e) {
        const final = m.attempts + 1 >= 5;
        await q(`UPDATE outbox SET attempts=attempts+1, error=$2, status=$3 WHERE id=$1`,
          [m.id, String(e.message || e).slice(0, 500), final ? 'fehler' : 'wartet']);
      }
    }
  } finally { sending = false; }
}

module.exports = { queueMail, flushOutbox, mailConfigured, EMAIL_RE };
