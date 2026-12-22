'use strict';
// Passwörter, Sitzungen, Zwei-Faktor (TOTP) – nur mit node:crypto.
const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const key = Buffer.from(keyB64, 'base64');
    const test = crypto.scryptSync(String(pw), Buffer.from(saltB64, 'base64'), key.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(key, test);
  } catch (_) { return false; }
}

// Passwortregel: mind. 10 Zeichen, mind. ein Buchstabe und eine Ziffer.
function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Das Passwort muss mindestens 10 Zeichen lang sein.';
  if (pw.length > 200) return 'Das Passwort ist zu lang.';
  if (!/[A-Za-zÄÖÜäöüß]/.test(pw) || !/\d/.test(pw)) return 'Das Passwort braucht mindestens einen Buchstaben und eine Ziffer.';
  return null;
}

// Gut lesbares Startpasswort (ohne verwechselbare Zeichen), z. B. "Kp7m-Qx3a-Hn9w".
function tempPassword() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const D = '23456789';
  const all = L + D;
  const chars = [];
  for (let i = 0; i < 12; i++) chars.push(all[crypto.randomInt(all.length)]);
  chars[0] = L[crypto.randomInt(L.length)];
  chars[11] = D[crypto.randomInt(D.length)];
  const s = chars.join('');
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}

const newToken = () => crypto.randomBytes(32).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

// ---------- TOTP (RFC 6238), kompatibel mit Google Authenticator, Microsoft Authenticator usw. ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = ((val << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(s) {
  s = String(s).replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0, val = 0; const out = [];
  for (const c of s) {
    const i = B32.indexOf(c); if (i < 0) continue;
    val = ((val << 5) | i) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const totpSecret = () => base32Encode(crypto.randomBytes(20));
function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(code % 1e6).padStart(6, '0');
}
function totp(secret, t = Date.now()) { return hotp(secret, Math.floor(t / 30000)); }
// Liefert den Zeitschritt des passenden Codes oder null. Der Server merkt sich den Schritt, damit ein Code nur einmal gilt.
function matchTotp(secret, code, t = Date.now()) {
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code) || !secret) return null;
  const c = Math.floor(t / 30000);
  let step = null;
  for (const d of [-1, 0, 1]) {
    if (crypto.timingSafeEqual(Buffer.from(hotp(secret, c + d)), Buffer.from(code))) step = c + d;
  }
  return step;
}
const verifyTotp = (secret, code, t) => matchTotp(secret, code, t) !== null;
function otpauthUrl(secret, account, issuer = 'Company OS') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// Absender für die Begrenzung. Bei IPv6 zählt das /64-Netz, sonst hätte ein einzelner Anschluss beliebig viele Adressen.
function ipKey(ip) {
  const s = String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '').toLowerCase();
  if (!s.includes(':')) return s;
  const [a, b] = s.split('::');
  const left = a ? a.split(':') : [];
  const right = b ? b.split(':') : [];
  const all = b === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return all.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// ---------- einfacher Rate-Limiter im Speicher ----------
function rateLimiter(max, windowMs) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs);
  timer.unref();
  const hit = key => {
    const now = Date.now();
    let e = hits.get(key);
    if (!e || e.reset < now) { e = { n: 0, reset: now + windowMs }; hits.set(key, e); }
    e.n++;
    return e.n <= max;
  };
  hit.reset = key => hits.delete(key);
  return hit;
}

module.exports = {
  hashPassword, verifyPassword, passwordProblem, tempPassword, newToken, sha256,
  totpSecret, totp, verifyTotp, matchTotp, otpauthUrl, rateLimiter, ipKey, base32Encode, base32Decode,
};
