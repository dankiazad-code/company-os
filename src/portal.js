'use strict';
// Kundenportal: Kunden der Firma verfolgen ihre Lieferungen selbst (nur lesen).
// Eigene Zugänge, eigenes Cookie, eigene Sitzungen. Eine Portal-Sitzung öffnet nie die Oberfläche der Firma.
// Firma und Kunde kommen immer aus der Sitzung, nie aus der Anfrage. Interne Angaben (Preise, Bestand, Lagerplätze,
// Mitarbeiter, Fahrer, Klärungsnotizen) verlassen den Server hier nicht.
const path = require('path');
const express = require('express');
const db = require('./db');
const A = require('./auth');
const ops = require('./ops');
const { EMAIL_RE } = require('./mail');
const { renderWarehouseDoc } = require('./render');
const { q, tx } = db;
const { UserError, str } = ops;

const COOKIE = 'cos_portal';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 14);
const IDLE_HOURS = Number(process.env.SESSION_IDLE_HOURS || 12);
const PAGE = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DUMMY = A.hashPassword(A.newToken()); // gleicher Aufwand, wenn es die E-Mail nicht gibt
const LOGIN_FAIL = 'E-Mail oder Passwort ist falsch. Nach 5 falschen Versuchen ist der Zugang 15 Minuten gesperrt.';

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Lieferungen eines Kunden ----------
const STATUS = `CASE WHEN d.status='storniert' THEN 'storniert' WHEN dn.delivered_at IS NOT NULL THEN 'zugestellt' WHEN dn.handed_at IS NOT NULL THEN 'unterwegs'
  WHEN p.picked_at IS NOT NULL THEN 'gepackt' WHEN p.id IS NOT NULL THEN 'vorbereitung' ELSE 'bestellt' END`;
// Aufträge mit Lagerware, immer auf Firma ($1) und Kunde ($2) beschränkt
const FROM = `FROM documents d LEFT JOIN picks p ON p.order_id=d.id LEFT JOIN delivery_notes dn ON dn.pick_id=p.id
  WHERE d.company_id=$1 AND d.customer_id=$2 AND d.type='Auftrag'
    AND (p.id IS NOT NULL OR EXISTS (SELECT 1 FROM document_lines l WHERE l.document_id=d.id AND l.article_id IS NOT NULL))`;

async function listDeliveries(c, who, { search = '', open = false, offset = 0 } = {}) {
  const r = await c.query(
    `SELECT x.*, (SELECT json_agg(json_build_object('service', l.service, 'unit', l.unit, 'qty', l.qty) ORDER BY l.pos)
                    FROM document_lines l WHERE l.document_id=x.id AND l.article_id IS NOT NULL) AS items
       FROM (SELECT d.id, d.no, d.customer_ref, d.date, d.created_at, ${STATUS} AS status, dn.handed_at, dn.delivered_at, dn.deviation,
                    CASE WHEN dn.handed_at IS NOT NULL THEN dn.no END AS dn_no ${FROM}) x
      WHERE ($3 = '' OR strpos(lower(concat_ws(' ', x.no, x.customer_ref, x.dn_no)), lower($3)) > 0
             OR EXISTS (SELECT 1 FROM document_lines l WHERE l.document_id=x.id AND strpos(lower(l.service), lower($3)) > 0))
        AND (NOT $4 OR x.status NOT IN ('zugestellt','storniert'))
      ORDER BY (x.status IN ('zugestellt','storniert')), x.date DESC, x.created_at DESC, x.id LIMIT ${PAGE + 1} OFFSET $5`,
    [who.company_id, who.customer_id, search, open, offset]);
  return { deliveries: r.rows.slice(0, PAGE).map(({ created_at, ...x }) => ({ ...x, items: x.items || [] })), more: r.rows.length > PAGE };
}

async function getDelivery(c, who, id) {
  if (!UUID.test(id)) throw new UserError('Lieferung nicht gefunden.', 404);
  const d = (await c.query(
    `SELECT d.id, d.no, d.customer_ref, d.date, ${STATUS} AS status, p.id AS pick_id, p.created_at AS prepared_at, p.picked_at,
            dn.id AS dn_id, dn.no AS dn_no, dn.handed_at, dn.delivered_at, dn.packages, dn.carrier, dn.received_by, dn.deviation,
            COALESCE(dn.ship_to, '') AS ship_to, COALESCE(dn.ship_hint, d.ship_hint) AS ship_hint ${FROM} AND d.id=$3`,
    [who.company_id, who.customer_id, id])).rows[0];
  if (!d) throw new UserError('Lieferung nicht gefunden.', 404);
  const lines = (await c.query(
    `SELECT l.id, l.service, l.unit, l.qty, a.per_unit, a.base_unit FROM document_lines l JOIN articles a ON a.id=l.article_id
      WHERE l.document_id=$1 ORDER BY l.pos`, [d.id])).rows;
  // Charge und MHD erst, wenn die Ware wirklich unterwegs ist: bis dahin kann sich die Zuteilung noch ändern
  const lots = d.handed_at ? (await c.query(
    'SELECT line_id, batch, best_before, qty_units, damaged_units, missing_units FROM pick_lines WHERE pick_id=$1 ORDER BY pos', [d.pick_id])).rows : [];
  const sent = !!d.handed_at;
  return {
    id: d.id, no: d.no, customer_ref: d.customer_ref, status: d.status, date: d.date,
    prepared_at: d.prepared_at, picked_at: d.picked_at, handed_at: d.handed_at, delivered_at: d.delivered_at,
    received_by: d.received_by || '', deviation: d.deviation || '', ship_hint: d.ship_hint || '',
    delivery_note: sent ? d.dn_no : null, packages: sent ? d.packages : null, carrier: sent ? d.carrier : '', ship_to: sent ? d.ship_to : '',
    items: lines.map(({ id: lid, ...l }) => {
      const own = lots.filter(x => x.line_id === lid), sum = k => own.reduce((n, x) => n + x[k], 0);
      return { ...l, damaged: sum('damaged_units'), missing: sum('missing_units'),
        lots: own.map(x => ({ batch: x.batch, best_before: x.best_before, qty: x.qty_units })) };
    }),
  };
}

// ---------- Portal (öffentlich erreichbar, hinter eigener Anmeldung) ----------
function cookieOf(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(String(req.headers.cookie || ''));
  return m ? m[1] : null;
}
function setCookie(req, res, token, maxAgeMs) {
  const secure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : (process.env.NODE_ENV === 'production' || req.secure);
  // Pfad = Portal genau dieser Firma: das Cookie geht nie an die Oberfläche der Firma oder an ein anderes Portal
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/portal/${req.company.public_key}; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`);
}

const portal = express.Router({ mergeParams: true });
portal.use(wrap(async (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  req.company = (await q('SELECT * FROM companies WHERE public_key=$1 AND portal_enabled', [String(req.params.key)])).rows[0];
  if (!req.company) return req.path.startsWith('/api/') ? res.status(404).json({ error: 'Dieses Kundenportal ist nicht verfügbar.' }) : res.status(404).type('text').send('Dieses Kundenportal ist nicht verfügbar.');
  if (!['GET', 'HEAD'].includes(req.method) && req.get('X-COS') !== '1') return res.status(403).json({ error: 'Anfrage abgelehnt.' });
  const token = cookieOf(req);
  if (token) {
    const s = (await q(
      `SELECT s.token_hash, s.last_seen, s.last_seen < now() - make_interval(hours => $3) AS idle, pu.*, cu.name AS customer_name, cu.no AS customer_no
         FROM portal_sessions s JOIN portal_users pu ON pu.id=s.portal_user_id JOIN customers cu ON cu.id=pu.customer_id AND cu.company_id=pu.company_id
        WHERE s.token_hash=$1 AND s.expires_at > now() AND pu.company_id=$2`, [A.sha256(token), req.company.id, IDLE_HOURS])).rows[0];
    if (s && s.idle) await q('DELETE FROM portal_sessions WHERE token_hash=$1', [s.token_hash]);
    else if (s) {
      req.who = s;
      if (Date.now() - new Date(s.last_seen).getTime() > 60e3) await q('UPDATE portal_sessions SET last_seen=now() WHERE token_hash=$1', [s.token_hash]);
    }
  }
  next();
}));

const signedIn = (req, res, next) => (req.who ? next() : res.status(401).json({ error: 'Bitte melden Sie sich an.' }));
const ready = [signedIn, (req, res, next) => (req.who.must_change_pw ? res.status(403).json({ error: 'Bitte legen Sie zuerst ein eigenes Passwort fest.', mustChangePw: true }) : next())];
const auditCtx = req => ({ company: req.company, user: null, ip: req.ip, label: 'Kundenportal' });

portal.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'portal.html'), { cacheControl: false }));
portal.get('/api/me', (req, res) => {
  const co = req.company, w = req.who;
  res.json({
    company: { name: co.name, phone: co.phone, email: co.email, demo: co.is_demo },
    user: w ? { name: w.name, email: w.email, customer: w.customer_name, customerNo: w.customer_no, mustChangePw: w.must_change_pw } : null,
  });
});

const loginLimiter = A.rateLimiter(20, 10 * 60e3);
portal.post('/api/login', wrap(async (req, res) => {
  if (!loginLimiter(A.ipKey(req.ip))) return res.status(429).json({ error: 'Zu viele Versuche. Bitte versuchen Sie es in 10 Minuten erneut.' });
  const email = str(req.body.email, 200).toLowerCase(), pw = String(req.body.password || '').slice(0, 300);
  const u = (await q('SELECT pu.*, pu.locked_until > now() AS locked, cu.no AS customer_no FROM portal_users pu JOIN customers cu ON cu.id=pu.customer_id WHERE pu.company_id=$1 AND lower(pu.email)=$2', [req.company.id, email])).rows[0];
  const ok = A.verifyPassword(pw, u ? u.password_hash : DUMMY);
  // Unbekannt, falsch und gesperrt antworten gleich, damit niemand herausfindet, welche Kunden einen Zugang haben
  if (!u || u.locked || !ok) {
    if (u && !u.locked) {
      await q(`UPDATE portal_users SET failed_logins=CASE WHEN failed_logins+1 >= 5 THEN 0 ELSE failed_logins+1 END,
                 locked_until=CASE WHEN failed_logins+1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id=$1`, [u.id]);
      await ops.audit(db.pool, auditCtx(req), `Kundenportal: Anmeldung fehlgeschlagen (${u.customer_no})`);
    }
    return res.status(401).json({ error: LOGIN_FAIL });
  }
  const token = A.newToken();
  await tx(async c => {
    await c.query('DELETE FROM portal_sessions WHERE expires_at < now()');
    await c.query('UPDATE portal_users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
    await c.query('INSERT INTO portal_sessions(token_hash, portal_user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))', [A.sha256(token), u.id, SESSION_DAYS]);
    await ops.audit(c, auditCtx(req), `Kundenportal: Anmeldung (${u.customer_no})`);
  });
  setCookie(req, res, token, SESSION_DAYS * 864e5);
  res.json({ ok: true });
}));
portal.post('/api/logout', wrap(async (req, res) => {
  if (req.who) await q('DELETE FROM portal_sessions WHERE token_hash=$1', [req.who.token_hash]);
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}));
const pwLimiter = A.rateLimiter(10, 10 * 60e3);
portal.post('/api/password', signedIn, wrap(async (req, res) => {
  if (!pwLimiter(req.who.id)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte versuchen Sie es in 10 Minuten erneut.' });
  const { current, next } = req.body;
  if (!A.verifyPassword(String(current || ''), req.who.password_hash)) throw new UserError('Das aktuelle Passwort stimmt nicht.');
  const p = A.passwordProblem(next);
  if (p) throw new UserError(p);
  if (current === next) throw new UserError('Bitte wählen Sie ein neues Passwort, nicht das bisherige.');
  await tx(async c => {
    await c.query('UPDATE portal_users SET password_hash=$2, must_change_pw=false WHERE id=$1', [req.who.id, A.hashPassword(next)]);
    await c.query('DELETE FROM portal_sessions WHERE portal_user_id=$1 AND token_hash<>$2', [req.who.id, req.who.token_hash]);
    await ops.audit(c, auditCtx(req), `Kundenportal: Passwort geändert (${req.who.customer_no})`);
  });
  res.json({ ok: true });
}));
portal.get('/api/deliveries', ready, wrap(async (req, res) => {
  const offset = Math.min(Math.max(parseInt(req.query.offset, 10) || 0, 0), 1e6);
  res.json(await listDeliveries(db.pool, req.who, { search: str(req.query.q, 100), open: req.query.open === '1', offset }));
}));
portal.get('/api/deliveries/:id', ready, wrap(async (req, res) => res.json(await getDelivery(db.pool, req.who, req.params.id))));
// Lieferschein als Druckseite, sobald die Ware unterwegs ist
portal.get('/lieferschein/:id', wrap(async (req, res) => {
  const back = `/portal/${req.company.public_key}`;
  if (!req.who || req.who.must_change_pw) return res.redirect(back);
  const id = UUID.test(req.params.id) ? req.params.id : null;
  const dn = id && (await q(
    `SELECT dn.id FROM delivery_notes dn JOIN documents d ON d.id=dn.order_id
      WHERE d.id=$1 AND d.company_id=$2 AND dn.company_id=$2 AND d.customer_id=$3 AND dn.handed_at IS NOT NULL`, [id, req.who.company_id, req.who.customer_id])).rows[0];
  if (!dn) return res.status(404).type('text').send('Lieferschein nicht gefunden.');
  res.type('html').send(await renderWarehouseDoc(db.pool, req.company, 'ls', dn.id, { back: `${back}#${id}` }));
}));
portal.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden.' }));

// ---------- Verwaltung durch den Inhaber ----------
function mount(app, { requireAuth, requireCompany, requireOwner, ctxOf }) {
  const owner = [requireAuth, requireCompany, requireOwner];
  const one = async (c, req) => {
    const u = UUID.test(req.params.id) && (await c.query(
      'SELECT pu.id, pu.email, cu.no AS customer_no FROM portal_users pu JOIN customers cu ON cu.id=pu.customer_id WHERE pu.id=$1 AND pu.company_id=$2 FOR UPDATE OF pu', [req.params.id, req.company.id])).rows[0];
    if (!u) throw new UserError('Zugang nicht gefunden.', 404);
    return u;
  };

  app.get('/api/portal', owner, wrap(async (req, res) => {
    const users = (await q(`SELECT pu.id, pu.customer_id, pu.name, pu.email, pu.must_change_pw, pu.last_login_at, cu.name AS customer, cu.no AS customer_no
      FROM portal_users pu JOIN customers cu ON cu.id=pu.customer_id WHERE pu.company_id=$1 ORDER BY cu.name, pu.name`, [req.company.id])).rows;
    res.json({ enabled: req.company.portal_enabled, path: `/portal/${req.company.public_key}`, users });
  }));
  app.put('/api/portal', owner, wrap(async (req, res) => {
    const on = req.body.enabled === true;
    await tx(async c => {
      await c.query('UPDATE companies SET portal_enabled=$2 WHERE id=$1', [req.company.id, on]);
      if (!on) await c.query('DELETE FROM portal_sessions s USING portal_users pu WHERE pu.id=s.portal_user_id AND pu.company_id=$1', [req.company.id]);
      await ops.audit(c, ctxOf(req), `Kundenportal ${on ? 'eingeschaltet' : 'ausgeschaltet'}`);
    });
    res.json({ ok: true });
  }));
  app.post('/api/portal/users', owner, wrap(async (req, res) => {
    const email = str(req.body.email, 200).toLowerCase(), name = str(req.body.name, 120), pw = A.tempPassword();
    if (!UUID.test(String(req.body.customerId || ''))) throw new UserError('Bitte einen Kunden auswählen.');
    if (!name) throw new UserError('Bitte einen Namen eingeben.');
    if (!EMAIL_RE.test(email)) throw new UserError('Bitte eine gültige E-Mail-Adresse eingeben.');
    await tx(async c => {
      const cu = (await c.query('SELECT * FROM customers WHERE id=$1 AND company_id=$2 FOR UPDATE', [req.body.customerId, req.company.id])).rows[0];
      if (!cu) throw new UserError('Kunde nicht gefunden.', 404);
      if (cu.anonymized) throw new UserError('Die Kontaktdaten dieses Kunden wurden gelöscht. Ein Zugang ist nicht mehr möglich.', 409);
      const r = await c.query(`INSERT INTO portal_users(company_id, customer_id, email, name, password_hash, created_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (company_id, lower(email)) DO NOTHING RETURNING id`, [req.company.id, cu.id, email, name, A.hashPassword(pw), req.user.id]);
      if (!r.rows.length) throw new UserError('Für diese E-Mail gibt es schon einen Zugang zum Kundenportal.', 409);
      await ops.audit(c, ctxOf(req), `Kundenportal: Zugang für ${cu.no} angelegt`);
    });
    res.json({ email, tempPassword: pw });
  }));
  app.post('/api/portal/users/:id/reset', owner, wrap(async (req, res) => {
    const pw = A.tempPassword();
    const u = await tx(async c => {
      const x = await one(c, req);
      await c.query('UPDATE portal_users SET password_hash=$2, must_change_pw=true, failed_logins=0, locked_until=NULL WHERE id=$1', [x.id, A.hashPassword(pw)]);
      await c.query('DELETE FROM portal_sessions WHERE portal_user_id=$1', [x.id]);
      await ops.audit(c, ctxOf(req), `Kundenportal: Passwort für ${x.customer_no} zurückgesetzt`);
      return x;
    });
    res.json({ email: u.email, tempPassword: pw });
  }));
  app.delete('/api/portal/users/:id', owner, wrap(async (req, res) => {
    await tx(async c => {
      const x = await one(c, req);
      await c.query('DELETE FROM portal_users WHERE id=$1', [x.id]);
      await ops.audit(c, ctxOf(req), `Kundenportal: Zugang für ${x.customer_no} entfernt`);
    });
    res.json({ ok: true });
  }));

  app.use('/portal/:key', portal);
}

module.exports = { mount, listDeliveries, getDelivery };
