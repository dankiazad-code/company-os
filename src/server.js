'use strict';
// Company OS – HTTP-Server (Express). Alle Fach-Routen sind auf die Firma der Sitzung beschränkt.
const path = require('path');
const express = require('express');
const db = require('./db');
const A = require('./auth');
const ops = require('./ops');
const { PRESETS, FLOWS, SOURCES } = require('./catalog');
const { mailConfigured, flushOutbox } = require('./mail');
const { createDemoCompany } = require('./demo');
const render = require('./render');
const { renderDocument, renderPublicForm, renderChat, renderWarehouseDoc } = render;
const L = require('./lager');
const N = require('./nachbestellung');
const M = require('./mahnung');
const R = require('./regal');
const X = require('./ablauf');
const { createMusterlauf } = require('./muster');
const besuch = require('./besuch');
const { importOrders } = require('./import');
const portal = require('./portal');
const mobil = require('./mobil');
const touren = require('./touren');
const { toCsv } = require('./csv');
const Bot = require('./chatbot');
const KI = require('./ki');
const { blockedReason } = require('./ki-zugang');
const team = require('./team');
const schulung = require('./schulung');
const QR = require('qrcode');

const { q, tx } = db;
const { UserError } = ops;
const hasPreset = k => Object.hasOwn(PRESETS, String(k));

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 14);
const IDLE_HOURS = Number(process.env.SESSION_IDLE_HOURS || 12);
const COOKIE = 'cos_sid';
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 1);
app.disable('x-powered-by');

// ---------- Sicherheits-Header ----------
const isApp = req => /^\/app(\/|$)/.test(req.path);
app.use((req, res, next) => {
  const embeddable = /^\/[fc]\//.test(req.path); // Formular und Chatfenster dürfen in fremde Websites
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': embeddable ? 'ALLOWALL' : 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    // Nur die Handy-App unter /app darf Kamera (Barcodes, Fotos) und Mikrofon (Sprachbefehle) nutzen und den Barcode-Leser (WebAssembly) starten
    'Permissions-Policy': `camera=(${isApp(req) ? 'self' : ''}), microphone=(${isApp(req) ? 'self' : ''}), geolocation=()`,
    'Content-Security-Policy': embeddable
      ? "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors *"
      : `default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'${isApp(req) ? " 'wasm-unsafe-eval'" : ''}; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  });
  // Kundendaten nie im Browser-Zwischenspeicher lassen (gemeinsam genutzte Rechner)
  if (/^\/(api|doc|lager)\//.test(req.path)) res.set('Cache-Control', 'no-store');
  if (IS_PROD && process.env.COOKIE_SECURE !== 'false') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use('/api/orders/import', express.json({ limit: '2mb' })); // Auftragsdatei mit bis zu 2.000 Zeilen
app.use(['/api/app/do', '/api/app/count'], mobil.jsonLimit); // Buchungen der Handy-App, auch mit Foto oder Unterschrift
app.use(express.json({ limit: '200kb' }));

// ---------- Hilfen ----------
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { /* unlesbares Cookie einer anderen Anwendung */ }
  }
  return out;
}
function setSessionCookie(req, res, token, maxAgeMs) {
  const secure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : (IS_PROD || req.secure);
  res.setHeader('Set-Cookie',
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`);
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ctxOf = req => ({ company: req.company, user: req.user, ip: req.ip });
// Vorgänge, die Bestand oder Bedarf ändern: danach in derselben Transaktion Nachbestellung und Ablaufwarnung prüfen
const stockTx = (req, fn) => tx(async c => {
  const ctx = ctxOf(req), r = await fn(c, ctx);
  await N.check(c, ctx);
  await X.check(c, ctx);
  return r;
});

// ---------- Sitzung laden ----------
async function loadSession(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return;
  const r = await q(
    `SELECT s.token_hash, s.company_id, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [A.sha256(token)]);
  if (!r.rows.length) return;
  const row = r.rows[0];
  if (!row.active || Date.now() - new Date(row.last_seen).getTime() > IDLE_HOURS * 3600e3) {
    await q('DELETE FROM sessions WHERE token_hash=$1', [row.token_hash]);
    return;
  }
  req.sessionHash = row.token_hash;
  req.sessionCompanyId = row.company_id;
  req.user = row;
  // last_seen höchstens einmal pro Minute schreiben
  if (Date.now() - new Date(row.last_seen).getTime() > 60e3) q('UPDATE sessions SET last_seen=now() WHERE token_hash=$1', [row.token_hash]).catch(() => {});
}

const visitWrites = A.rateLimiter(200, 10 * 60e3);
app.use('/api', wrap(async (req, res, next) => {
  // CSRF-Schutz: ändernde Anfragen nur mit eigenem Header (Browser senden ihn nicht von fremden Seiten)
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.path.startsWith('/public/') && req.get('X-COS') !== '1') {
    return res.status(403).json({ error: 'Anfrage abgelehnt.' });
  }
  await loadSession(req);
  // Demo-Besucher: eigene Musterfirma frei benutzen, sonst nichts ändern und nichts anderes lesen
  if (req.user?.is_demo_visitor && !req.path.startsWith('/public/')) {
    const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (!(reads ? besuch.mayRead : besuch.mayWrite)(req.path)) return res.status(403).json({ error: 'Das ist in der Demo ausgeschaltet.' });
    if (!reads && !visitWrites(req.user.id)) return res.status(429).json({ error: 'Das waren viele Eingaben auf einmal. Bitte kurz warten.' });
  }
  next();
}));

const requireAuth = (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Bitte melde dich an.' });
  if (req.user.must_change_pw) return res.status(403).json({ error: 'Bitte zuerst ein eigenes Passwort festlegen.', mustChangePw: true });
  next();
};
const requireAdmin = (req, res, next) => {
  if (!req.user?.is_platform_admin) return res.status(403).json({ error: 'Nur für Administratoren.' });
  next();
};
const requireCompany = wrap(async (req, res, next) => {
  if (!req.sessionCompanyId) return res.status(409).json({ error: 'Bitte zuerst eine Firma wählen.', noCompany: true });
  const r = await q(
    `SELECT co.*, m.role FROM companies co LEFT JOIN memberships m ON m.company_id = co.id AND m.user_id = $2 WHERE co.id = $1`,
    [req.sessionCompanyId, req.user.id]);
  const co = r.rows[0];
  if (!co || (!co.role && !req.user.is_platform_admin)) return res.status(403).json({ error: 'Kein Zugriff auf diese Firma.', noCompany: true });
  req.role = co.role || 'admin';
  delete co.role;
  req.company = co;
  next();
});
const requireOwner = (req, res, next) => {
  if (!['owner', 'admin'].includes(req.role)) return res.status(403).json({ error: 'Das darf nur der Inhaber der Firma.' });
  next();
};

async function memberships(userId) {
  return (await q(
    `SELECT co.id, co.name, co.is_demo, m.role FROM memberships m JOIN companies co ON co.id = m.company_id
      WHERE m.user_id = $1 ORDER BY co.is_demo, co.name`, [userId])).rows;
}

async function createSession(req, res, user, companyId) {
  const token = A.newToken();
  await q(`INSERT INTO sessions(token_hash, user_id, company_id, expires_at, ip, user_agent)
           VALUES ($1,$2,$3, now() + ($4 || ' days')::interval, $5, $6)`,
    [A.sha256(token), user.id, companyId, String(SESSION_DAYS), req.ip, String(req.get('user-agent') || '').slice(0, 300)]);
  setSessionCookie(req, res, token, SESSION_DAYS * 864e5);
}

// ---------- Anmeldung ----------
const loginLimiter = A.rateLimiter(20, 10 * 60e3);   // je Absender, egal für welchen Zugang
const guessLimiter = A.rateLimiter(5, 15 * 60e3);    // je Zugang und Absender: Fremde können den Inhaber nicht aussperren
const totpLimiter = A.rateLimiter(5, 15 * 60e3);     // je Zugang: falsche Codes trotz richtigem Passwort
const pwLimiter = A.rateLimiter(10, 15 * 60e3);      // Passwortabfragen innerhalb einer Sitzung
const LOCK_AFTER = 50;                               // je Zugang über alle Absender: Schutz gegen verteiltes Raten
const NO_USER_HASH = A.hashPassword(A.newToken());

app.post('/api/auth/login', wrap(async (req, res) => {
  const from = A.ipKey(req.ip);
  if (!loginLimiter(from)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte in 10 Minuten erneut versuchen.' });
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 200);
  const pw = String(req.body.password || '').slice(0, 200);
  // Gezählt wird vor der Prüfung, damit gleichzeitige Anfragen die Grenze nicht umgehen. Gilt auch für unbekannte Adressen.
  const who = `${email}|${from}`;
  if (!guessLimiter(who)) return res.status(429).json({ error: 'Zu viele falsche Versuche. Bitte in 15 Minuten erneut versuchen.' });
  const u = (await q('SELECT * FROM users WHERE lower(email) = $1', [email])).rows[0];
  const pwOk = A.verifyPassword(pw, u ? u.password_hash : NO_USER_HASH);
  const locked = !!u && !!u.locked_until && new Date(u.locked_until) > new Date();
  // Unbekannt, deaktiviert, gesperrt und falsches Passwort sehen von außen gleich aus
  if (!u || !u.active || locked || !pwOk) {
    if (u && !pwOk && !locked) {
      await q(`UPDATE users SET locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + interval '15 minutes' ELSE locked_until END,
                 failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END WHERE id=$1`, [u.id, LOCK_AFTER]);
    }
    if (u) await q(`INSERT INTO audit_log(user_id, user_label, action, ip) VALUES ($1,$2,'Anmeldung fehlgeschlagen',$3)`, [u.id, u.email, req.ip]);
    return res.status(401).json({ error: 'E-Mail oder Passwort ist falsch, oder der Zugang ist gerade gesperrt.' });
  }
  if (u.totp_enabled) {
    guessLimiter.reset(who);
    if (!req.body.totp) return res.json({ needTotp: true });
    if (!totpLimiter(u.id)) return res.status(429).json({ error: 'Zu viele falsche Codes. Bitte in 15 Minuten erneut versuchen.', needTotp: true });
    const step = A.matchTotp(u.totp_secret, req.body.totp);
    // Jeder Code gilt nur einmal, auch bei zwei gleichzeitigen Anmeldungen
    const fresh = step !== null && (await q('UPDATE users SET totp_last_step=$2 WHERE id=$1 AND COALESCE(totp_last_step, 0) < $2 RETURNING id', [u.id, step])).rows.length;
    if (!fresh) {
      await q(`INSERT INTO audit_log(user_id, user_label, action, ip) VALUES ($1,$2,'Anmeldung: falscher Bestätigungscode',$3)`, [u.id, u.email, req.ip]);
      return res.status(401).json({ error: 'Der Bestätigungscode stimmt nicht oder wurde schon benutzt. Bitte den nächsten Code abwarten.', needTotp: true });
    }
    totpLimiter.reset(u.id);
  }
  guessLimiter.reset(who);
  await q('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
  const ms = await memberships(u.id);
  const companyId = (ms.find(m => !m.is_demo) || ms[0])?.id || null;
  await createSession(req, res, u, companyId);
  await q(`INSERT INTO audit_log(company_id, user_id, user_label, action, ip) VALUES ($1,$2,$3,'Anmeldung',$4)`, [companyId, u.id, u.name || u.email, req.ip]);
  res.json({ ok: true, mustChangePw: u.must_change_pw });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  if (req.user?.is_demo_visitor) await tx(c => besuch.endVisit(c, req.user));
  else if (req.sessionHash) await q('DELETE FROM sessions WHERE token_hash=$1', [req.sessionHash]);
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
}));

app.get('/api/me', wrap(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Bitte melde dich an.' });
  const u = req.user;
  res.json({
    user: { id: u.id, email: u.email, name: u.name, isAdmin: u.is_platform_admin, mustChangePw: u.must_change_pw, totp: u.totp_enabled, isGuest: u.is_demo_visitor },
    companies: await memberships(u.id),
    companyId: req.sessionCompanyId,
    mail: mailConfigured(),
  });
}));

app.post('/api/me/password', wrap(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Bitte melde dich an.' });
  const { current, next } = req.body;
  if (!pwLimiter(req.user.id)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte in 15 Minuten erneut versuchen.' });
  if (!A.verifyPassword(String(current || ''), req.user.password_hash)) return res.status(400).json({ error: 'Das aktuelle Passwort stimmt nicht.' });
  const p = A.passwordProblem(next);
  if (p) return res.status(400).json({ error: p });
  if (current === next) return res.status(400).json({ error: 'Bitte ein neues Passwort wählen, nicht das bisherige.' });
  await q('UPDATE users SET password_hash=$2, must_change_pw=false WHERE id=$1', [req.user.id, A.hashPassword(next)]);
  // andere Sitzungen beenden
  await q('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [req.user.id, req.sessionHash]);
  await q(`INSERT INTO audit_log(company_id, user_id, user_label, action, ip) VALUES ($1,$2,$3,'Passwort geändert',$4)`,
    [req.sessionCompanyId, req.user.id, req.user.name || req.user.email, req.ip]);
  res.json({ ok: true });
}));

app.put('/api/me', requireAuth, wrap(async (req, res) => {
  const name = ops.str(req.body.name, 120);
  if (!name) throw new UserError('Bitte einen Namen eingeben.');
  await q('UPDATE users SET name=$2 WHERE id=$1', [req.user.id, name]);
  res.json({ ok: true });
}));

// Zwei-Faktor einrichten: Schlüssel erzeugen, mit Code bestätigen, abschalten.
app.post('/api/me/totp/setup', requireAuth, wrap(async (req, res) => {
  if (req.user.totp_enabled) throw new UserError('Zwei-Faktor ist bereits aktiv.');
  const secret = A.totpSecret();
  await q('UPDATE users SET totp_secret=$2 WHERE id=$1', [req.user.id, secret]);
  const url = A.otpauthUrl(secret, req.user.email);
  const svg = await QR.toString(url, { type: 'svg', margin: 1, width: 200, errorCorrectionLevel: 'M' });
  res.json({ secret, url, qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') });
}));
app.post('/api/me/totp/enable', requireAuth, wrap(async (req, res) => {
  if (!req.user.totp_secret || !A.verifyTotp(req.user.totp_secret, req.body.code)) throw new UserError('Der Code stimmt nicht. Bitte den aktuellen Code aus der App eingeben.');
  await q('UPDATE users SET totp_enabled=true WHERE id=$1', [req.user.id]);
  await q(`INSERT INTO audit_log(company_id, user_id, user_label, action, ip) VALUES ($1,$2,$3,'Zwei-Faktor eingeschaltet',$4)`,
    [req.sessionCompanyId, req.user.id, req.user.name || req.user.email, req.ip]);
  res.json({ ok: true });
}));
app.post('/api/me/totp/disable', requireAuth, wrap(async (req, res) => {
  if (!pwLimiter(req.user.id)) throw new UserError('Zu viele Versuche. Bitte in 15 Minuten erneut versuchen.', 429);
  if (!A.verifyPassword(String(req.body.password || ''), req.user.password_hash)) throw new UserError('Das Passwort stimmt nicht.');
  await q('UPDATE users SET totp_enabled=false, totp_secret=NULL, totp_last_step=NULL WHERE id=$1', [req.user.id]);
  await q(`INSERT INTO audit_log(company_id, user_id, user_label, action, ip) VALUES ($1,$2,$3,'Zwei-Faktor ausgeschaltet',$4)`,
    [req.sessionCompanyId, req.user.id, req.user.name || req.user.email, req.ip]);
  res.json({ ok: true });
}));

app.post('/api/session/company', requireAuth, wrap(async (req, res) => {
  const id = String(req.body.companyId || '');
  const ok = req.user.is_platform_admin
    ? (await q('SELECT 1 FROM companies WHERE id::text=$1', [id])).rows.length
    : (await q('SELECT 1 FROM memberships WHERE user_id=$1 AND company_id::text=$2', [req.user.id, id])).rows.length;
  if (!ok) return res.status(403).json({ error: 'Kein Zugriff auf diese Firma.' });
  await q('UPDATE sessions SET company_id=$2 WHERE token_hash=$1', [req.sessionHash, id]);
  // Öffnet der Administrator eine Firma, in der er kein Mitglied ist, sieht deren Inhaber das im Änderungsprotokoll
  if (req.user.is_platform_admin && id !== req.sessionCompanyId) {
    await q(`INSERT INTO audit_log(company_id, user_id, user_label, action, ip) SELECT $1::uuid, $2::uuid, $3, 'Administrator hat die Firma geöffnet', $4
      WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE company_id=$1::uuid AND user_id=$2::uuid)`, [id, req.user.id, req.user.name || req.user.email, req.ip]);
  }
  res.json({ ok: true });
}));

// ---------- Gesamtstand der Firma ----------
app.get('/api/state', requireAuth, requireCompany, wrap(async (req, res) => {
  const id = req.company.id;
  const [services, customers, documents, lines, log, flows, outbox, auditR, stock, reorders, expiring] = await Promise.all([
    q('SELECT id, name, price, unit, position FROM services WHERE company_id=$1 ORDER BY position, name', [id]),
    q('SELECT * FROM customers WHERE company_id=$1 ORDER BY created_at DESC', [id]),
    q('SELECT * FROM documents WHERE company_id=$1 ORDER BY date DESC, no DESC', [id]),
    q('SELECT * FROM document_lines WHERE company_id=$1 ORDER BY document_id, pos', [id]),
    q(`SELECT l.id, l.flow, l.text, l.human, l.created_at, u.name AS by FROM activity_log l LEFT JOIN users u ON u.id = l.user_id
        WHERE l.company_id=$1 ORDER BY l.created_at DESC, l.id DESC LIMIT 150`, [id]),
    q('SELECT flow_id, enabled FROM flow_settings WHERE company_id=$1', [id]),
    q(`SELECT id, customer_id, document_id, flow, to_addr, subject, body, status, error, created_at, sent_at FROM outbox
        WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100`, [id]),
    q('SELECT id, user_label, action, ip, created_at FROM audit_log WHERE company_id=$1 ORDER BY created_at DESC, id DESC LIMIT 300', [id]),
    N.levels(db.pool, id), N.openList(db.pool, id), X.list(db.pool, id),
  ]);
  const linesBy = new Map(documents.rows.map(d => [d.id, d.lines = []]));
  for (const l of lines.rows) linesBy.get(l.document_id)?.push(l);
  const flowsOn = {};
  for (const f of FLOWS) flowsOn[f.id] = true;
  for (const r of flows.rows) flowsOn[r.flow_id] = r.enabled;
  await M.attach(db.pool, req.company, documents.rows, flowsOn[7]);
  // Zugestellt und geklärt, aber noch nicht berechnet. Schreibt ein anderes Programm die Rechnungen, entfällt der Hinweis
  const billable = !flowsOn[5] || req.company.demo_expires_at ? [] : (await q(`SELECT d.id FROM documents d JOIN delivery_notes dn ON dn.order_id=d.id WHERE d.company_id=$1 AND d.type='Auftrag' AND d.status='in Arbeit' AND dn.delivered_at IS NOT NULL AND dn.deviation<>'offen'`, [id])).rows.map(r => r.id);
  const rentDue = flowsOn[15] ? await R.dueList(db.pool, id) : [];
  res.json({
    company: req.company, role: req.role, rentDue,
    services: services.rows, customers: customers.rows, documents: documents.rows,
    billable, log: log.rows, flowsOn, outbox: outbox.rows, stock, reorders, expiring,
    audit: ['owner', 'admin'].includes(req.role) ? auditR.rows : [],
    catalog: { presets: PRESETS, flows: FLOWS, sources: SOURCES },
    ki: req.company.ai_assistant_on && !blockedReason(req.company),
    mail: mailConfigured(), serverTime: new Date().toISOString(),
    ...(req.user.is_demo_visitor ? { tour: besuch.tour } : {}),
  });
}));

// ---------- Firmendaten, Leistungen, Automatisierungen ----------
app.put('/api/company', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const b = req.body, s = ops.str;
  const name = s(b.name, 200);
  if (!name) throw new UserError('Bitte den Firmennamen eingeben.');
  const preset = hasPreset(b.preset) ? b.preset : req.company.preset;
  const rate = Number(b.vat_rate);
  if (!(rate >= 0 && rate <= 30)) throw new UserError('Der Steuersatz muss zwischen 0 und 30 liegen.');
  const reviewUrl = s(b.review_url, 500);
  if (reviewUrl && !/^https:\/\//.test(reviewUrl)) throw new UserError('Der Bewertungslink muss mit https:// beginnen.');
  await tx(async c => {
    await c.query(
      `UPDATE companies SET name=$2, city=$3, street=$4, zip=$5, email=$6, phone=$7, tax_no=$8, vat_id=$9, iban=$10, bank=$11,
         vat_rate=$12, small_business=$13, review_url=$14, website_hero=$15, preset=$16 WHERE id=$1`,
      [req.company.id, name, s(b.city, 120), s(b.street, 200), s(b.zip, 12), s(b.email, 200), s(b.phone, 60), s(b.tax_no, 60), s(b.vat_id, 30),
        s(b.iban, 40).replace(/\s+/g, ' ').toUpperCase(), s(b.bank, 120), rate, !!b.small_business, reviewUrl, s(b.website_hero, 200), preset]);
    await ops.audit(c, ctxOf(req), 'Firmendaten geändert');
  });
  res.json({ ok: true });
}));

app.put('/api/services', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const list = Array.isArray(req.body.services) ? req.body.services : [];
  if (list.length > 100) throw new UserError('Höchstens 100 Leistungen.');
  const clean = list.map((x, i) => ({ id: x.id || null, name: ops.str(x.name, 200), price: ops.r2(x.price), unit: ops.str(x.unit, 40) || 'Pauschal', position: i }))
    .filter(x => x.name);
  if (clean.some(x => !(x.price >= 0))) throw new UserError('Preise dürfen nicht negativ sein.');
  await tx(async c => {
    const keep = clean.filter(x => x.id).map(x => x.id);
    await c.query('DELETE FROM services WHERE company_id=$1 AND NOT (id::text = ANY($2::text[]))', [req.company.id, keep]);
    for (const x of clean) {
      if (x.id) await c.query('UPDATE services SET name=$3, price=$4, unit=$5, position=$6 WHERE id::text=$1 AND company_id=$2', [x.id, req.company.id, x.name, x.price, x.unit, x.position]);
      else await c.query('INSERT INTO services(company_id, name, price, unit, position) VALUES ($1,$2,$3,$4,$5)', [req.company.id, x.name, x.price, x.unit, x.position]);
    }
    await ops.audit(c, ctxOf(req), `Leistungen und Preise gespeichert (${clean.length})`);
  });
  res.json({ ok: true });
}));

app.post('/api/setup/finish', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  await q('UPDATE companies SET setup_done=true WHERE id=$1', [req.company.id]);
  res.json({ ok: true });
}));

app.put('/api/flows/:id', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  await tx(c => ops.setFlow(c, ctxOf(req), req.params.id, !!req.body.enabled));
  res.json({ ok: true });
}));

app.put('/api/billing', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  res.json(await tx(c => M.saveSettings(c, ctxOf(req), req.body || {})));
}));

// ---------- Kunden ----------
app.post('/api/customers', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await tx(c => ops.createCustomer(c, ctxOf(req), req.body, { serviceId: req.body.serviceId || null }));
  res.json({ id: r.customer.id, no: r.customer.no, draft: r.draft ? r.draft.no : null });
}));
app.put('/api/customers/:id', requireAuth, requireCompany, wrap(async (req, res) => {
  await tx(c => ops.updateCustomer(c, ctxOf(req), req.params.id, req.body));
  res.json({ ok: true });
}));
app.post('/api/customers/:id/erase', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  res.json(await tx(c => ops.eraseCustomer(c, ctxOf(req), req.params.id)));
}));
// Art. 15 DSGVO: alle gespeicherten Daten zu einer Person als JSON
app.get('/api/customers/:id/export', requireAuth, requireCompany, wrap(async (req, res) => {
  const cu = await ops.getCustomer(db.pool, req.company.id, req.params.id);
  const docs = (await q(`SELECT no, type, customer_ref, service, qty, price, amount, vat, gross, status, date, due, paid_at,
      (SELECT json_agg(json_build_object('betrag', p.amount, 'eingang', p.paid_at) ORDER BY p.paid_at) FROM payments p WHERE p.document_id=documents.id) AS zahlungen,
      (SELECT json_agg(json_build_object('stufe', x.level, 'offen', x.open, 'gebuehr', x.fee, 'zinsen', x.interest, 'datum', x.created_at) ORDER BY x.level) FROM dunnings x WHERE x.document_id=documents.id) AS mahnungen,
      dun_hold_note AS mahnstopp,
      (SELECT json_agg(json_build_object('leistung', l.service, 'menge', l.qty, 'einheit', l.unit, 'preis', l.price, 'betrag', l.amount) ORDER BY l.pos) FROM document_lines l WHERE l.document_id=documents.id) AS positionen
      FROM documents WHERE customer_id=$1 ORDER BY date`, [cu.id])).rows;
  const mails = (await q('SELECT subject, to_addr, status, created_at, sent_at FROM outbox WHERE customer_id=$1 ORDER BY created_at', [cu.id])).rows;
  const lief = (await q(`SELECT dn.no AS lieferschein, d.no AS auftrag, dn.ship_to AS lieferanschrift, dn.ship_hint AS lieferhinweis, dn.delivered_at AS zugestellt, dn.received_by AS angenommen_von, dn.deviation_note AS bemerkung
      FROM delivery_notes dn JOIN documents d ON d.id=dn.order_id WHERE d.customer_id=$1 ORDER BY dn.created_at`, [cu.id])).rows;
  const ki = (await q(`SELECT created_at AS zeitpunkt, model AS modell, status FROM ai_runs WHERE customer_id=$1 ORDER BY created_at`, [cu.id])).rows;
  const lz = (await q('SELECT from_min, to_min, unload_min, closed_days FROM delivery_prefs WHERE customer_id=$1', [cu.id])).rows[0];
  const uhr = m => (m == null ? null : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  const lieferzeiten = lz ? { annahme_ab: uhr(lz.from_min), annahme_bis: uhr(lz.to_min), dauer_minuten: lz.unload_min, keine_annahme_am: lz.closed_days.map(d => ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'][d]) } : null;
  const portalZugaenge = (await q('SELECT name, email, created_at AS angelegt, last_login_at AS zuletzt_angemeldet FROM portal_users WHERE customer_id=$1 ORDER BY created_at', [cu.id])).rows;
  const fotos = (await q(`SELECT p.id, p.kind AS art, p.note AS bemerkung, p.created_at AS aufgenommen FROM photos p LEFT JOIN delivery_notes dn ON dn.id=p.delivery_note_id LEFT JOIN documents d ON d.id=dn.order_id
      WHERE p.customer_id=$1 OR d.customer_id=$1 ORDER BY p.created_at`, [cu.id])).rows;
  const miete = (await q(`SELECT r.no AS vertrag, l.code AS platz, s.price AS miete_netto_je_monat, s.start_date::text AS beginn, s.end_date::text AS letzter_tag, r.goods AS lagergut, r.note AS notiz
      FROM rentals r JOIN rental_spaces s ON s.rental_id=r.id JOIN locations l ON l.id=s.location_id WHERE r.customer_id=$1 ORDER BY r.no, l.code`, [cu.id])).rows;
  await tx(c => ops.audit(c, ctxOf(req), `Datenauskunft zu ${cu.no} erstellt (Art. 15 DSGVO)`));
  const out = {
    erstellt: new Date().toISOString(), verantwortlicher: { name: req.company.name, anschrift: `${req.company.street}, ${req.company.zip} ${req.company.city}`.trim(), email: req.company.email },
    person: { kundennummer: cu.no, name: cu.name, ansprechpartner: cu.contact, email: cu.email, telefon: cu.phone, strasse: cu.street, plz: cu.zip, ort: cu.city,
      quelle: cu.source, einwilligung: cu.consent, einwilligung_am: cu.consent_at, notiz: cu.note, angelegt: cu.created_at },
    belege: docs, lieferungen: lief, regalplaetze: miete, lieferzeiten, emails: mails, kundenportal: portalZugaenge, fotos,
    ki_verarbeitung: ki.length ? { dienst: 'Anthropic (Claude API), USA', inhalt: 'Text der Anfrage ohne erkannte Kontaktdaten, Stand der eigenen Belege', vorgaenge: ki } : 'keine',
    zwecke: 'Bearbeitung von Anfragen, Angeboten, Aufträgen und Rechnungen (Art. 6 Abs. 1 lit. b DSGVO); Aufbewahrung von Rechnungen 8 Jahre (§ 147 AO).',
  };
  res.set('Content-Disposition', `attachment; filename="Auskunft-${cu.no}.json"`);
  res.json(out);
}));

// ---------- Belege ----------
app.post('/api/documents', requireAuth, requireCompany, wrap(async (req, res) => {
  const d = await tx(c => ops.createOffer(c, ctxOf(req), req.body));
  res.json({ id: d.id, no: d.no });
}));
app.post('/api/documents/:id/action', requireAuth, requireCompany, wrap(async (req, res) => {
  const action = String(req.body.action || '');
  if (['cancel'].includes(action) && !['owner', 'admin'].includes(req.role)) throw new UserError('Stornieren darf nur der Inhaber.', 403);
  const msg = await stockTx(req, (c, ctx) => ops.docAction(c, ctx, req.params.id, action));
  flushOutbox().catch(() => {});
  res.json({ ok: true, message: msg });
}));

// Zahlungen und Mahnwesen
app.post('/api/documents/:id/payment', requireAuth, requireCompany, wrap(async (req, res) => {
  const { amount, date } = req.body || {};
  if (!(Number(amount) > 0)) throw new UserError('Bitte einen Betrag größer als 0 eingeben.');
  const message = await tx(async c => {
    const d = await ops.getDoc(c, req.company.id, req.params.id, true);
    return M.bookPayment(c, ctxOf(req), d, await ops.getCustomer(c, req.company.id, d.customer_id), { amount, date: ops.str(date, 20) });
  });
  flushOutbox().catch(() => {});
  res.json({ ok: true, message });
}));
app.delete('/api/payments/:id', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  res.json(await tx(c => M.removePayment(c, ctxOf(req), req.params.id)));
}));
app.get('/api/documents/:id/dunning', requireAuth, requireCompany, wrap(async (req, res) => {
  res.json(await M.preview(db.pool, ctxOf(req), req.params.id));
}));
app.post('/api/documents/:id/dunning', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await tx(async c => {
    const d = await ops.getDoc(c, req.company.id, req.params.id, true);
    return M.approve(c, ctxOf(req), d, await ops.getCustomer(c, req.company.id, d.customer_id), req.body && req.body.level);
  });
  flushOutbox().catch(() => {});
  res.json(r);
}));
app.post('/api/documents/:id/hold', requireAuth, requireCompany, wrap(async (req, res) => {
  res.json(await tx(c => M.setHold(c, ctxOf(req), req.params.id, req.body || {})));
}));

// Auftrag ohne Angebot, einzeln oder als Datei aus dem Warenwirtschaftsprogramm
app.post('/api/orders', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await stockTx(req, (c, ctx) => ops.createOrder(c, ctx, req.body || {}));
  res.json({ id: r.order.id, no: r.order.no, repeated: r.repeated, message: r.message });
}));
app.post('/api/orders/import', requireAuth, requireCompany, wrap(async (req, res) => {
  res.json(await stockTx(req, (c, ctx) => importOrders(c, ctx, req.body || {})));
}));

// Firma der Sitzung für Druckseiten; antwortet selbst, wenn der Zugriff fehlt
async function pageCompany(req, res) {
  await loadSession(req);
  if (!req.user || !req.sessionCompanyId || req.user.must_change_pw) { res.redirect('/'); return null; }
  const co = (await q(`SELECT co.* FROM companies co WHERE co.id=$1 AND (EXISTS (SELECT 1 FROM memberships m WHERE m.company_id=co.id AND m.user_id=$2) OR $3)`,
    [req.sessionCompanyId, req.user.id, req.user.is_platform_admin])).rows[0];
  if (!co) res.status(403).send('Kein Zugriff.');
  return co || null;
}

// Druckansicht (Browser: Drucken → Als PDF sichern)
app.get('/doc/:id', wrap(async (req, res) => {
  const co = await pageCompany(req, res);
  if (!co) return;
  const d = await ops.getDoc(db.pool, co.id, req.params.id).catch(() => null);
  if (!d) return res.status(404).send('Beleg nicht gefunden.');
  d.lines = await ops.linesOf(db.pool, d.id);
  const cu = await ops.getCustomer(db.pool, co.id, d.customer_id);
  res.type('html').send(renderDocument(co, d, cu));
}));

app.get('/mahnung/:id', wrap(async (req, res) => {
  const co = await pageCompany(req, res);
  if (!co) return;
  const x = (await q('SELECT * FROM dunnings WHERE id::text=$1 AND company_id=$2', [req.params.id, co.id])).rows[0];
  if (!x) return res.status(404).send('Mahnung nicht gefunden.');
  const d = await ops.getDoc(db.pool, co.id, x.document_id);
  res.type('html').send(render.dunningPage(co, d, await ops.getCustomer(db.pool, co.id, d.customer_id), x));
}));

// ---------- Lager und Versand ----------
app.get('/api/lager', requireAuth, requireCompany, wrap(async (req, res) => {
  const [lager, tours] = await Promise.all([L.overview(db.pool, req.company), touren.ofOrders(db.pool, req.company)]);
  res.json({ ...lager, tours });
}));
const lagerPost = (path, fn) => app.post(path, requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await stockTx(req, (c, ctx) => fn(c, ctx, req.params.id, req.body || {}));
  flushOutbox().catch(() => {}); // eine Zustellung kann die Rechnung auslösen
  res.json(r && r.message ? r : { ok: true, ...(r || {}) });
}));
lagerPost('/api/lager/articles', (c, ctx, _, b) => L.addArticle(c, ctx, b).then(a => ({ message: `Artikel ${a.sku} angelegt. Er steht jetzt auch in der Preisliste.`, id: a.id })));
lagerPost('/api/lager/articles/:id', (c, ctx, id, b) => L.updateArticle(c, ctx, id, b).then(a => ({ message: `Steuersatz zu ${a.sku} gespeichert.` })));
lagerPost('/api/lager/locations', (c, ctx, _, b) => L.addLocation(c, ctx, b).then(l => ({ message: `Lagerplatz ${l.code} angelegt.`, id: l.id })));
lagerPost('/api/lager/staff', (c, ctx, _, b) => L.addStaff(c, ctx, b).then(s => ({ message: `${s.name} ist im Lager-Team.`, id: s.id })));
lagerPost('/api/lager/purchase-orders', (c, ctx, _, b) => L.addPurchaseOrder(c, ctx, b).then(p => ({ message: `Einkaufsbestellung ${p.no} angelegt.`, id: p.id })));
lagerPost('/api/lager/purchase-orders/:id/cancel', (c, ctx, id) => L.cancelPurchaseOrder(c, ctx, id));
lagerPost('/api/lager/articles/:id/reorder', (c, ctx, id, b) => N.setRule(c, ctx, id, b));
lagerPost('/api/lager/reorders/:id/release', (c, ctx, id, b) => N.release(c, ctx, id, b));
lagerPost('/api/lager/reorders/:id/reject', (c, ctx, id) => N.reject(c, ctx, id));
lagerPost('/api/lager/articles/:id/warn-days', (c, ctx, id, b) => X.setWarnDays(c, ctx, id, b));
lagerPost('/api/lager/expiry/seen', (c, ctx, _, b) => X.seen(c, ctx, b));
lagerPost('/api/lager/expiry/write-off', (c, ctx, _, b) => X.writeOff(c, ctx, b));
lagerPost('/api/lager/purchase-orders/:id/receive', (c, ctx, id, b) => L.receive(c, ctx, id, b));
lagerPost('/api/lager/orders/:id', (c, ctx, id, b) => L.setOrderArticle(c, ctx, id, b).then(() => ({ message: 'Lieferangaben gespeichert.' })));
lagerPost('/api/lager/orders/:id/allocate', (c, ctx, id, b) => L.allocate(c, ctx, id, b));
lagerPost('/api/lager/picks/:id/confirm', (c, ctx, id, b) => L.confirmPick(c, ctx, id, b));
lagerPost('/api/lager/picks/:id/delivery-note', (c, ctx, id, b) => L.createDeliveryNote(c, ctx, id, b));
lagerPost('/api/lager/delivery-notes/:id/handover', (c, ctx, id, b) => L.handOver(c, ctx, id, b));
lagerPost('/api/lager/delivery-notes/:id/delivered', (c, ctx, id, b) => L.confirmDelivery(c, ctx, id, b));
lagerPost('/api/lager/delivery-notes/:id/clear', (c, ctx, id, b) => L.clearDeviation(c, ctx, id, b));

// ---------- Vermietete Regalplätze ----------
app.get('/api/regal', requireAuth, requireCompany, wrap(async (req, res) => {
  res.json(await R.overview(db.pool, req.company));
}));
const regalPost = (path, fn) => app.post(path, requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const { message, id } = await tx(c => fn(c, ctxOf(req), req.params.id, req.body || {}));
  flushOutbox().catch(() => {});
  res.json({ ok: true, message, id });
}));
regalPost('/api/regal/locations', (c, ctx, _, b) => R.addLocations(c, ctx, b));
regalPost('/api/regal/rentals', (c, ctx, _, b) => R.createRental(c, ctx, b));
regalPost('/api/regal/rentals/:id/spaces', (c, ctx, id, b) => R.addSpaces(c, ctx, id, b));
regalPost('/api/regal/rentals/:id/end', (c, ctx, id, b) => R.endSpaces(c, ctx, id, b));
regalPost('/api/regal/rentals/:id/bill', (c, ctx, id) => R.bill(c, ctx, id));

const sendCsv = (res, name, rows) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\w.-]+/g, '_')}.csv"`);
  res.send(toCsv(rows));
};
app.get('/api/lager/delivery-notes.csv', requireAuth, requireCompany, wrap(async (req, res) => {
  const rows = await L.checkedRows(db.pool, req.company);
  await tx(c => ops.audit(c, ctxOf(req), `Geprüfte Liefermengen heruntergeladen (${rows.length - 1} Zeilen)`));
  sendCsv(res, 'Liefermengen', rows);
}));
// Rückruf: Herkunft, Empfänger und Restbestand einer Charge (als Daten, CSV oder Druckseite)
app.get('/api/lager/batches/:batch', requireAuth, requireCompany, wrap(async (req, res) => {
  const csv = req.query.format === 'csv' || /\.csv$/i.test(req.params.batch);
  const t = await L.traceBatch(db.pool, req.company, req.params.batch.replace(/\.csv$/i, ''));
  if (!csv) return res.json(t);
  await tx(c => ops.audit(c, ctxOf(req), `Rückrufliste zu Charge ${t.batch} heruntergeladen`));
  sendCsv(res, `Charge-${t.batch}`, L.traceCsv(t));
}));
app.get('/lager/charge/:batch', wrap(async (req, res) => {
  const co = await pageCompany(req, res);
  if (!co) return;
  const t = await L.traceBatch(db.pool, co, req.params.batch).catch(e => { if (e instanceof UserError) return null; throw e; });
  if (!t) return res.status(404).send('Charge nicht gefunden.');
  res.type('html').send(render.chargePage(co, t));
}));

// Druckansichten: Lieferschein (ls), Abholnachweis (wa), Eingangsbeleg (we), Entnahmeauftrag (pl)
app.get('/lager/:kind/:id', wrap(async (req, res) => {
  const co = await pageCompany(req, res);
  if (!co) return;
  const kind = req.params.kind;
  if (!['ls', 'wa', 'we', 'pl'].includes(kind)) return res.status(404).send('Nicht gefunden.');
  const html = await renderWarehouseDoc(db.pool, co, kind, req.params.id).catch(e => { if (e.code === '22P02') return null; throw e; });
  if (!html) return res.status(404).send('Beleg nicht gefunden.');
  res.type('html').send(html);
}));

// ---------- KI-Assistent ----------
const kiLimiter = A.rateLimiter(15, 5 * 60e3);
app.get('/api/ki', requireAuth, requireCompany, wrap(async (req, res) => res.json(await KI.status(db.pool, req.company))));
app.put('/api/ki', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  await tx(c => KI.setOn(c, ctxOf(req), req.body.on === true));
  res.json({ ok: true });
}));
// Zeigt, was nach dem Entfernen der Personendaten gesendet würde. Ruft den KI-Dienst nicht auf.
app.post('/api/ki/vorschau', requireAuth, requireCompany, wrap(async (req, res) => {
  KI.requireOn(req.company);
  const cu = await KI.getCustomer(db.pool, req.company, req.body.customerId);
  res.json({ text: KI.redact(KI.cleanText(req.body.text), cu) });
}));
app.post('/api/ki/vorschlag', requireAuth, requireCompany, wrap(async (req, res) => {
  if (!kiLimiter(req.user.id)) throw new UserError('Zu viele Anfragen hintereinander. Bitte in 5 Minuten erneut versuchen.', 429);
  res.json(await KI.suggest(db, ctxOf(req), { customerId: req.body.customerId, text: req.body.text, branche: PRESETS[req.company.preset]?.label }));
}));
app.post('/api/ki/:id/angebot', requireAuth, requireCompany, wrap(async (req, res) => {
  res.json(await tx(c => KI.makeOffer(c, ctxOf(req), req.params.id, req.body)));
}));
app.post('/api/ki/:id/antwort', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await tx(c => KI.makeReply(c, ctxOf(req), req.params.id, req.body));
  flushOutbox().catch(() => {});
  res.json(r);
}));
app.put('/api/admin/companies/:id/ki', requireAuth, requireAdmin, wrap(async (req, res) => {
  await tx(c => KI.setLive(c, ctxOf(req), req.params.id, req.body));
  res.json({ ok: true });
}));
// ---------- Schichtplan, Urlaub, Schulung ----------
app.use('/api/team/trainings', requireAuth, requireCompany, schulung.router);
app.use('/api/team', requireAuth, requireCompany, team.router);
// ---------- Tourenplanung ----------
touren.mount(app, { db, wrap, requireAuth, requireCompany, ctxOf, pageCompany, stockTx });
// ---------- Handy-App ----------
mobil.mount(app, { db, wrap, requireAuth, requireCompany, requireOwner, ctxOf, pageCompany, stockTx, flushOutbox });

// ---------- Postausgang ----------
app.post('/api/outbox/:id/manual', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await q(`UPDATE outbox SET status='gesendet', sent_at=now(), error='von Hand versendet' WHERE id::text=$1 AND company_id=$2 AND status IN ('ohne_versand','fehler') RETURNING subject`,
    [req.params.id, req.company.id]);
  if (!r.rows.length) throw new UserError('E-Mail nicht gefunden.', 404);
  await tx(c => ops.audit(c, ctxOf(req), `E-Mail „${r.rows[0].subject}“ als von Hand versendet markiert`));
  res.json({ ok: true });
}));
app.post('/api/outbox/:id/retry', requireAuth, requireCompany, wrap(async (req, res) => {
  if (!mailConfigured() || req.company.is_demo) throw new UserError('Es ist kein Mailserver eingerichtet.');
  const r = await q(`UPDATE outbox SET status='wartet', attempts=0, error=NULL WHERE id::text=$1 AND company_id=$2 AND status IN ('ohne_versand','fehler') RETURNING id`,
    [req.params.id, req.company.id]);
  if (!r.rows.length) throw new UserError('E-Mail nicht gefunden.', 404);
  flushOutbox().catch(() => {});
  res.json({ ok: true });
}));

// ---------- Steuerberater-Export ----------
app.get('/api/export/invoices.csv', requireAuth, requireCompany, wrap(async (req, res) => {
  const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
  const params = [req.company.id];
  let where = '';
  if (m) { where = ` AND d.date >= $2 AND d.date < $3`; params.push(new Date(+m[1], +m[2] - 1, 1), new Date(+m[1], +m[2], 1)); }
  const rows = (await q(
    `SELECT d.id, d.no, d.date, d.due, d.paid_at, d.status, d.service, d.qty, d.price, d.amount, d.vat_rate, d.vat, d.gross, cu.no AS cno, cu.name AS cname
       FROM documents d JOIN customers cu ON cu.id=d.customer_id WHERE d.company_id=$1 AND d.type IN ('Rechnung','Storno')${where} ORDER BY d.no`, params)).rows;
  const lines = (await q('SELECT document_id, amount, vat_rate FROM document_lines WHERE document_id = ANY($1::uuid[])', [rows.map(r => r.id)])).rows;
  const by = new Map(rows.map(r => [r.id, []]));
  for (const l of lines) by.get(l.document_id).push(l);
  const f = n => Number(n).toFixed(2).replace('.', ',');
  const dd = d => (d ? ops.fmtD(d) : '');
  const out = [['Rechnungsnr', 'Datum', 'Fällig', 'Bezahlt am', 'Status', 'Kundennr', 'Kunde', 'Leistung', 'Menge', 'Einzelpreis', 'Netto', 'USt-Satz', 'USt', 'Brutto']];
  for (const r of rows) {
    // Rechnungen mit mehreren Steuersätzen ergeben je Satz eine Zeile
    const t = ops.taxes(by.get(r.id));
    const parts = t.length > 1 ? t.map(x => ({ qty: 1, price: x.net, amount: x.net, vat_rate: x.rate, vat: x.vat, gross: ops.r2(x.net + x.vat) })) : [r];
    for (const p of parts) out.push([r.no, dd(r.date), dd(r.due), dd(r.paid_at), r.status, r.cno, r.cname, r.service, f(p.qty), f(p.price), f(p.amount), f(p.vat_rate), f(p.vat), f(p.gross)]);
  }
  await tx(c => ops.audit(c, ctxOf(req), `Rechnungsexport${m ? ' ' + m[0] : ''} heruntergeladen (${rows.length} Rechnungen)`));
  await tx(c => ops.log(c, ctxOf(req), 9, `Steuerberater-Export${m ? ' ' + m[0] : ''} erstellt (${rows.length} Rechnungen)`, true));
  sendCsv(res, `Rechnungen-${m ? m[0] : 'alle'}`, out);
}));

// ---------- Gewinn-Auswertung und Einkaufspreise (nur Inhaber) ----------
require('./gewinn').routes(app, { guard: [requireAuth, requireCompany], wrap, tx, db, ctxOf, sendCsv });

// ---------- Team (Inhaber verwaltet Zugänge seiner Firma) ----------
app.get('/api/users', requireAuth, requireCompany, wrap(async (req, res) => {
  const r = await q(
    `SELECT u.id, u.name, u.email, u.active, u.totp_enabled, u.must_change_pw, u.last_login_at, m.role, m.created_at
       FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id=$1 ORDER BY m.role DESC, u.name`, [req.company.id]);
  res.json({ users: r.rows });
}));

async function addUserToCompany(c, ctx, { name, email, role }) {
  email = ops.str(email, 200).toLowerCase();
  name = ops.str(name, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Bitte eine gültige E-Mail-Adresse eingeben.');
  if (!name) throw new UserError('Bitte einen Namen eingeben.');
  if (!['owner', 'member'].includes(role)) role = 'member';
  const ex = (await c.query('SELECT * FROM users WHERE lower(email)=$1', [email])).rows[0];
  let tempPw = null, userId;
  if (ex) {
    userId = ex.id;
    // Fremde Zugänge darf nur der Administrator verknüpfen. Ein Inhaber nur Personen aus seinen eigenen Firmen oder ohne Firma.
    if (!ctx.user.is_platform_admin) {
      const m = (await c.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM memberships o WHERE o.company_id=m.company_id AND o.user_id=$2 AND o.role='owner'))::int AS own FROM memberships m WHERE m.user_id=$1`, [userId, ctx.user.id])).rows[0];
      if (ex.is_platform_admin || (m.n > 0 && !m.own)) throw new UserError('Für diese E-Mail-Adresse gibt es schon einen Zugang. Bitte den Administrator fragen.', 409);
    }
    if (!ex.active) await c.query('UPDATE users SET active=true WHERE id=$1', [userId]);
    const has = (await c.query('SELECT 1 FROM memberships WHERE user_id=$1 AND company_id=$2', [userId, ctx.company.id])).rows.length;
    if (has) throw new UserError('Diese Person hat bereits Zugang zu dieser Firma.');
  } else {
    tempPw = A.tempPassword();
    userId = (await c.query('INSERT INTO users(email, name, password_hash, must_change_pw) VALUES ($1,$2,$3,true) RETURNING id',
      [email, name, A.hashPassword(tempPw)])).rows[0].id;
  }
  await c.query('INSERT INTO memberships(user_id, company_id, role) VALUES ($1,$2,$3)', [userId, ctx.company.id, role]);
  await ops.audit(c, ctx, `Zugang für ${email} angelegt (${role === 'owner' ? 'Inhaber' : 'Mitarbeiter'})`);
  return { userId, tempPassword: tempPw, existing: !!ex };
}

app.post('/api/users', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  res.json(await tx(c => addUserToCompany(c, ctxOf(req), req.body)));
}));

async function assertMember(companyId, userId) {
  const r = await q('SELECT m.role, u.email, u.is_platform_admin FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=$1 AND m.user_id::text=$2', [companyId, userId]);
  if (!r.rows.length) throw new UserError('Person nicht gefunden.', 404);
  return r.rows[0];
}
// Zeilensperre auf der Firma, damit zwei gleichzeitige Änderungen nicht beide den vorletzten Inhaber entfernen
async function ownerCount(c, companyId) {
  await c.query('SELECT 1 FROM companies WHERE id=$1 FOR UPDATE', [companyId]);
  return (await c.query(`SELECT count(*)::int AS n FROM memberships WHERE company_id=$1 AND role='owner'`, [companyId])).rows[0].n;
}

app.post('/api/users/:id/reset', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const m = await assertMember(req.company.id, req.params.id);
  if (m.is_platform_admin && !req.user.is_platform_admin) throw new UserError('Dieser Zugang kann hier nicht zurückgesetzt werden.', 403);
  // Wer in mehreren Firmen ist, darf nur von einem Plattform-Admin zurückgesetzt werden.
  const other = (await q('SELECT count(*)::int AS n FROM memberships WHERE user_id::text=$1 AND company_id<>$2', [req.params.id, req.company.id])).rows[0].n;
  if (other > 0 && !req.user.is_platform_admin) throw new UserError('Diese Person hat Zugang zu weiteren Firmen. Bitte den Administrator fragen.', 403);
  const pw = A.tempPassword();
  await tx(async c => {
    await c.query('UPDATE users SET password_hash=$2, must_change_pw=true, failed_logins=0, locked_until=NULL, totp_enabled=false, totp_secret=NULL, totp_last_step=NULL WHERE id::text=$1', [req.params.id, A.hashPassword(pw)]);
    await c.query('DELETE FROM sessions WHERE user_id::text=$1', [req.params.id]);
    await ops.audit(c, ctxOf(req), `Passwort für ${m.email} zurückgesetzt`);
  });
  res.json({ tempPassword: pw });
}));

app.put('/api/users/:id', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const m = await assertMember(req.company.id, req.params.id);
  const role = req.body.role === 'owner' ? 'owner' : 'member';
  await tx(async c => {
    if (m.role === 'owner' && role === 'member' && await ownerCount(c, req.company.id) <= 1) throw new UserError('Es muss mindestens einen Inhaber geben.');
    await c.query('UPDATE memberships SET role=$3 WHERE company_id=$1 AND user_id::text=$2', [req.company.id, req.params.id, role]);
    await ops.audit(c, ctxOf(req), `Rolle von ${m.email} auf ${role === 'owner' ? 'Inhaber' : 'Mitarbeiter'} gesetzt`);
  });
  res.json({ ok: true });
}));

app.delete('/api/users/:id', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  const m = await assertMember(req.company.id, req.params.id);
  if (req.params.id === req.user.id) throw new UserError('Du kannst dir nicht selbst den Zugang entziehen.');
  await tx(async c => {
    if (m.role === 'owner' && await ownerCount(c, req.company.id) <= 1) throw new UserError('Es muss mindestens einen Inhaber geben.');
    await team.onMemberRemoved(c, req.company.id, req.params.id);
    await c.query('DELETE FROM memberships WHERE company_id=$1 AND user_id::text=$2', [req.company.id, req.params.id]);
    await c.query('DELETE FROM sessions WHERE user_id::text=$1 AND company_id=$2', [req.params.id, req.company.id]);
    await ops.audit(c, ctxOf(req), `Zugang von ${m.email} entfernt`);
  });
  res.json({ ok: true });
}));

// ---------- Beispielfirma ----------
const demoLimiter = A.rateLimiter(10, 60 * 60e3);
app.post('/api/demo', requireAuth, wrap(async (req, res) => {
  if (!demoLimiter(req.user.id)) throw new UserError('Die Beispielfirma wurde gerade sehr oft neu erzeugt. Bitte später erneut versuchen.', 429);
  const preset = hasPreset(req.body.preset) ? req.body.preset : 'handwerk';
  const id = await createDemoCompany(req.user, preset, req.ip);
  await q('UPDATE sessions SET company_id=$2 WHERE token_hash=$1', [req.sessionHash, id]);
  res.json({ ok: true, companyId: id });
}));

// ---------- Plattform-Administration ----------
app.get('/api/admin/companies', requireAuth, requireAdmin, wrap(async (req, res) => {
  const r = await q(
    `SELECT co.id, co.name, co.city, co.is_demo, co.created_at, co.ai_live_ok_at,
            (SELECT count(*)::int FROM memberships m WHERE m.company_id=co.id) AS users,
            (SELECT count(*)::int FROM customers cu WHERE cu.company_id=co.id) AS customers,
            (SELECT string_agg(u.email, ', ') FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.company_id=co.id AND m.role='owner') AS owners
       FROM companies co WHERE co.demo_expires_at IS NULL ORDER BY co.is_demo, co.created_at DESC`);
  res.json({ companies: r.rows });
}));

app.post('/api/admin/companies', requireAuth, requireAdmin, wrap(async (req, res) => {
  const name = ops.str(req.body.name, 200);
  if (!name) throw new UserError('Bitte den Firmennamen eingeben.');
  const preset = hasPreset(req.body.preset) ? req.body.preset : 'handwerk';
  const out = await tx(async c => {
    const co = (await c.query('INSERT INTO companies(name, city, preset) VALUES ($1,$2,$3) RETURNING *', [name, ops.str(req.body.city, 120), preset])).rows[0];
    const ctx = { company: co, user: req.user, ip: req.ip };
    await ops.audit(c, ctx, `Firma „${name}“ angelegt`);
    const u = await addUserToCompany(c, ctx, { name: req.body.ownerName, email: req.body.ownerEmail, role: 'owner' });
    return { companyId: co.id, ...u };
  });
  res.json(out);
}));

// Stand der Datensicherung; der Dienst „backup“ schreibt ihn nach jedem Lauf in die Datenbank
app.get('/api/admin/backup', requireAuth, requireAdmin, wrap(async (req, res) => {
  const rows = (await q(`SELECT kind, ok, info, last_run, last_ok, (last_ok IS NULL OR last_ok < now() - CASE WHEN kind='probe' THEN interval '9 days' ELSE interval '26 hours' END) AS overdue FROM backup_status`)).rows;
  res.json({ backup: Object.fromEntries(rows.map(r => [r.kind, r])) });
}));

// Musterlauf für die Vorführung: Musterfirma, Kundenauftrag und Gast-Zugang in einem Schritt
app.post('/api/admin/musterlauf', requireAuth, requireAdmin, wrap(async (req, res) => {
  const out = await tx(c => createMusterlauf(c, { user: req.user, ip: req.ip }, { guestEmail: req.body.guestEmail, guestName: req.body.guestName, zweiter: !!req.body.zweiter }, addUserToCompany));
  res.json(out);
}));

// Demo-Link für Interessenten: ein- und ausschalten
app.get('/api/admin/demo-link', requireAuth, requireAdmin, wrap(async (req, res) => {
  res.json({ link: besuch.publicLink(await besuch.linkOf(db.pool)) });
}));
app.post('/api/admin/demo-link', requireAuth, requireAdmin, wrap(async (req, res) => {
  const on = req.body.on === true, who = { user: req.user, ip: req.ip };
  const l = await tx(c => (on ? besuch.switchOn(c, who) : besuch.switchOff(c, who)));
  res.json({ link: besuch.publicLink(l || null) });
}));

app.post('/api/admin/companies/:id/delete', requireAuth, requireAdmin, wrap(async (req, res) => {
  const co = (await q('SELECT * FROM companies WHERE id::text=$1', [req.params.id])).rows[0];
  if (!co) throw new UserError('Firma nicht gefunden.', 404);
  if (String(req.body.confirm || '').trim() !== co.name) throw new UserError('Zur Bestätigung bitte den Firmennamen genau eintippen.');
  const inv = (await q(`SELECT count(*)::int AS n FROM documents WHERE company_id=$1 AND type='Rechnung'`, [co.id])).rows[0].n;
  if (inv > 0 && !co.is_demo) throw new UserError('Diese Firma hat Rechnungen. Wegen der Aufbewahrungspflicht (8 Jahre) kann sie nicht gelöscht werden.');
  await tx(async c => {
    await c.query('DELETE FROM documents WHERE company_id=$1', [co.id]);
    await c.query('DELETE FROM companies WHERE id=$1', [co.id]);
    await c.query(`INSERT INTO audit_log(user_id, user_label, action, ip) VALUES ($1,$2,$3,$4)`, [req.user.id, req.user.email, `Firma „${co.name}“ gelöscht`, req.ip]);
  });
  // verwaiste Nutzer (ohne Firma, kein Admin) deaktivieren
  await q(`UPDATE users SET active=false WHERE NOT is_platform_admin AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=users.id)`);
  res.json({ ok: true });
}));

// ---------- Chatbot: Pflege ----------
app.get('/api/chatbot', requireAuth, requireCompany, wrap(async (req, res) => {
  const bot = await Bot.load(db.pool, req.company);
  const open = await q('SELECT id, text, created_at FROM chat_open_questions WHERE company_id=$1 ORDER BY created_at DESC LIMIT 50', [req.company.id]);
  res.json({ settings: bot.settings, answers: bot.answers, builtIn: bot.entries.slice(bot.answers.filter(a => a.answer).length), open: open.rows,
    suggestions: Bot.suggestionsFor(req.company), defaultGreeting: Bot.defaultGreeting(req.company), aiBlocked: blockedReason(req.company) });
}));
app.put('/api/chatbot', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  await tx(c => Bot.save(c, ctxOf(req), req.body || {}));
  res.json({ ok: true });
}));
app.delete('/api/chatbot/open/:id', requireAuth, requireCompany, requireOwner, wrap(async (req, res) => {
  await q('DELETE FROM chat_open_questions WHERE id::text=$1 AND company_id=$2', [req.params.id, req.company.id]);
  res.json({ ok: true });
}));

// ---------- Öffentliches Anfrageformular (Website) ----------
const leadLimiter = A.rateLimiter(5, 10 * 60e3);      // je Absender
const leadCompanyLimiter = A.rateLimiter(60, 60 * 60e3); // je Firma: das Formular verschickt Eingangsbestätigungen und darf keine Mailschleuder werden
app.use('/api/public', (req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
async function publicCompany(key) {
  return (await q('SELECT * FROM companies WHERE public_key=$1', [String(key || '')])).rows[0];
}
app.get('/api/public/form/:key', wrap(async (req, res) => {
  const co = await publicCompany(req.params.key);
  if (!co) return res.status(404).json({ error: 'Formular nicht gefunden.' });
  const s = await q('SELECT id, name, price, unit FROM services WHERE company_id=$1 ORDER BY position, name', [co.id]);
  res.json({ name: co.name, city: co.city, hero: co.website_hero || PRESETS[co.preset]?.hero || '', services: s.rows });
}));
app.post('/api/public/lead/:key', wrap(async (req, res) => {
  if (!leadLimiter(A.ipKey(req.ip))) return res.status(429).json({ error: 'Zu viele Anfragen. Bitte später erneut versuchen.' });
  const co = await publicCompany(req.params.key);
  if (!co) return res.status(404).json({ error: 'Formular nicht gefunden.' });
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // Honeypot gegen Bots
  if (!leadCompanyLimiter(co.id)) return res.status(429).json({ error: 'Gerade gehen sehr viele Anfragen ein. Bitte später erneut versuchen.' });
  if (!b.consent) throw new UserError('Bitte der Datenschutzerklärung zustimmen.');
  if (!ops.str(b.email) && !ops.str(b.phone)) throw new UserError('Bitte E-Mail oder Telefon angeben.');
  const r = await tx(c => ops.createCustomer(c, { company: co, user: null, ip: req.ip, label: 'Website-Formular' }, {
    name: b.name || b.contact, contact: b.contact || b.name, email: b.email, phone: b.phone, city: b.city,
    source: 'Website', consent: true, note: ops.str(b.message, 2000),
  }, { serviceId: b.serviceId || null, viaWebsite: true }));
  flushOutbox().catch(() => {});
  res.json({ ok: true, no: r.customer.no });
}));
app.get('/f/:key', wrap(async (req, res) => {
  const co = await publicCompany(req.params.key);
  if (!co) return res.status(404).send('Formular nicht gefunden.');
  const s = await q('SELECT id, name, price, unit FROM services WHERE company_id=$1 ORDER BY position, name', [co.id]);
  res.type('html').send(renderPublicForm(co, s.rows, PRESETS));
}));

// ---------- Öffentliches Chatfenster (Website) ----------
const chatLimiter = A.rateLimiter(30, 10 * 60e3);
// Eingeschaltet für alle; ausgeschaltet nur als Vorschau für angemeldete Nutzer dieser Firma
async function publicBot(req) {
  const co = await publicCompany(req.params.key);
  if (!co) return null;
  const bot = await Bot.load(db.pool, co);
  if (!bot.settings.enabled) {
    if (!req.user) await loadSession(req);
    if (!req.user || req.sessionCompanyId !== co.id) return null;
  }
  return { co, bot };
}
app.get('/api/public/chat/:key', wrap(async (req, res) => {
  const x = await publicBot(req);
  if (!x) return res.status(404).json({ error: 'Der Chat ist gerade nicht verfügbar.' });
  res.json(Bot.publicConfig(x.co, x.bot));
}));
app.post('/api/public/chat/:key', wrap(async (req, res) => {
  if (!chatLimiter(A.ipKey(req.ip))) return res.status(429).json({ error: 'Das waren viele Fragen auf einmal. Bitte versuchen Sie es in ein paar Minuten erneut.' });
  const x = await publicBot(req);
  if (!x) return res.status(404).json({ error: 'Der Chat ist gerade nicht verfügbar.' });
  res.json(await Bot.reply(db.pool, x.co, x.bot, req.body?.messages));
}));
app.post('/api/public/chat/:key/lead', wrap(async (req, res) => {
  if (!leadLimiter(A.ipKey(req.ip))) return res.status(429).json({ error: 'Zu viele Anfragen. Bitte später erneut versuchen.' });
  const x = await publicBot(req);
  if (!x) return res.status(404).json({ error: 'Der Chat ist gerade nicht verfügbar.' });
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // Honeypot gegen Bots
  if (!b.consent) throw new UserError('Bitte bestätigen Sie die Einwilligung.');
  if (!ops.str(b.email) && !ops.str(b.phone)) throw new UserError('Bitte E-Mail oder Telefon angeben.');
  if (!leadCompanyLimiter(x.co.id)) return res.status(429).json({ error: 'Gerade gehen sehr viele Anfragen ein. Bitte später erneut versuchen.' });
  const r = await tx(c => ops.createCustomer(c, { company: x.co, user: null, ip: req.ip, label: 'Website-Chat' }, {
    name: b.company || b.name, contact: b.name, email: b.email, phone: b.phone,
    source: 'Website', consent: true, note: Bot.leadNote(b.message, b.messages),
  }, { viaWebsite: 'den Website-Chat' }));
  flushOutbox().catch(() => {});
  res.json({ ok: true, no: r.customer.no });
}));
app.get('/c/:key', wrap(async (req, res) => {
  const x = await publicBot(req);
  if (!x) return res.status(404).type('text').send('Der Chat ist gerade nicht verfügbar.');
  res.type('html').send(renderChat(x.co, Bot.publicConfig(x.co, x.bot)));
}));

// ---------- Demo zum Anklicken ----------
// Der Aufruf des Links zeigt nur die Startseite. Erst der Knopf legt eine Musterfirma an (Vorschau-Programme lösen nichts aus).
app.get('/demo/:key', wrap(async (req, res) => {
  await loadSession(req);
  const ok = !!(await besuch.validLink(db.pool, req.params.key));
  const state = req.user?.is_demo_visitor && req.sessionCompanyId ? 'laeuft' : req.user ? 'angemeldet' : 'neu';
  res.set('Cache-Control', 'no-store').status(ok ? 200 : 404).type('html').send(render.demoPage(ok, state));
}));
const visitLimiter = A.rateLimiter(10, 10 * 60e3);
app.post('/api/demo-visit', wrap(async (req, res) => {
  if (!visitLimiter(A.ipKey(req.ip))) return res.status(429).json({ error: 'Zu viele Versuche. Bitte in 10 Minuten erneut versuchen.' });
  const { user, company } = await tx(c => besuch.startVisit(c, { key: req.body.key, ip: req.ip }));
  if (req.user?.is_demo_visitor) await tx(c => besuch.endVisit(c, req.user));
  if (req.sessionHash) await q('DELETE FROM sessions WHERE token_hash=$1', [req.sessionHash]);
  await createSession(req, res, user, company.id);
  res.json({ ok: true });
}));
app.post('/api/demo-visit/restart', requireAuth, requireCompany, wrap(async (req, res) => {
  if (!req.user.is_demo_visitor) throw new UserError('Nur in der Demo möglich.', 403);
  await tx(c => besuch.restartVisit(c, ctxOf(req)));
  res.json({ ok: true });
}));
// ---------- Kundenportal ----------
portal.mount(app, { requireAuth, requireCompany, requireOwner, ctxOf });

// ---------- Statische Oberfläche ----------
app.get('/healthz', wrap(async (req, res) => { await q('SELECT 1'); res.json({ ok: true }); }));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: IS_PROD ? '1h' : 0 }));

// ---------- Fehler ----------
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ungültige Anfrage.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Die Datei ist zu groß. Aufträge dürfen höchstens 2 MB haben, Fotos höchstens 3 MB.' });
  if (['22021', '22003', '22008', '22007'].includes(err.code)) return res.status(400).json({ error: 'Eine Eingabe enthält unzulässige Zeichen, ein unmögliches Datum oder eine zu große Zahl.' });
  if (err.code === '22P02') return res.status(404).json({ error: 'Nicht gefunden.' });
  console.error('[Fehler]', req.method, req.path, err);
  res.status(500).json({ error: 'Da ist etwas schiefgelaufen. Bitte noch einmal versuchen.' });
});

module.exports = { app };
