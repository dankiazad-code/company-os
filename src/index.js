'use strict';
// Startpunkt: Datenbank migrieren, ersten Admin anlegen (falls gewünscht), Server und Hintergrunddienste starten.
const db = require('./db');
const A = require('./auth');
const ops = require('./ops');
const N = require('./nachbestellung');
const X = require('./ablauf');
const { flushOutbox } = require('./mail');
const team = require('./team');
const schulung = require('./schulung');
const push = require('./push');
const mobil = require('./mobil');

async function bootstrapAdmin() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!email || !pw) return;
  const ex = await db.q('SELECT 1 FROM users WHERE lower(email)=$1', [email]);
  if (ex.rows.length) return;
  const p = A.passwordProblem(pw);
  if (p) { console.error('[start] ADMIN_PASSWORD ungültig:', p); return; }
  await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin, must_change_pw) VALUES ($1,$2,$3,true,true)`,
    [email, process.env.ADMIN_NAME || 'Administrator', A.hashPassword(pw)]);
  console.log('[start] Administrator angelegt:', email, '(Passwort muss beim ersten Login geändert werden)');
}

// Zeitregeln für alle Firmen; jede Firma in eigener Transaktion.
async function runAllTimedRules() {
  const cos = (await db.q('SELECT * FROM companies WHERE demo_expires_at IS NULL')).rows;
  let n = 0;
  for (const co of cos) {
    try {
      const ctx = { company: co, user: null, label: 'Automatik' };
      n += await db.tx(async c => await ops.runTimedRules(c, ctx) + await N.check(c, ctx) + await X.check(c, ctx));
    } catch (e) { console.error('[automatik]', co.id, e.message); }
    try { n += await db.tx(c => require('./touren').autoPlan(c, { company: co, user: null, label: 'Automatik' })); } catch (e) { console.error('[touren]', co.id, e.message); }
  }
  await mobil.cleanup(db);
  // Abgelaufene Demo-Besuche und Sitzungen aufräumen
  await db.tx(c => require('./besuch').cleanUp(c)).catch(e => console.error('[demo]', e.message));
  await db.q('DELETE FROM sessions WHERE expires_at < now()');
  await require('./chatbot').purge(db.pool);
  await team.purgeSick(db.pool);
  await schulung.cleanFiles();
  return n;
}

async function main() {
  await db.migrate();
  await bootstrapAdmin();
  const { app } = require('./server');
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`[start] Company OS läuft auf Port ${port}`));
  const every = Number(process.env.RULES_INTERVAL_MIN || 10) * 60e3;
  setTimeout(() => runAllTimedRules().catch(e => console.error(e)), 5000);
  setInterval(() => runAllTimedRules().catch(e => console.error(e)), every);
  setInterval(() => push.flush().catch(e => console.error('[push]', e.message)), 10e3);
  setInterval(() => flushOutbox().catch(e => console.error('[mail]', e.message)), 60e3);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { runAllTimedRules, bootstrapAdmin };
