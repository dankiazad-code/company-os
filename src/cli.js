'use strict';
// Verwaltung über die Kommandozeile.
//   node src/cli.js create-admin <email> "<Name>"    Plattform-Administrator anlegen (zeigt Startpasswort)
//   node src/cli.js reset-password <email>           Neues Startpasswort für einen Zugang
const db = require('./db');
const A = require('./auth');

async function main() {
  const [cmd, email, name] = process.argv.slice(2);
  await db.migrate();
  if (cmd === 'create-admin' && email) {
    const pw = A.tempPassword();
    const ex = (await db.q('SELECT id FROM users WHERE lower(email)=lower($1)', [email])).rows[0];
    if (ex) {
      await db.q('UPDATE users SET is_platform_admin=true, active=true, password_hash=$2, must_change_pw=true, failed_logins=0, locked_until=NULL WHERE id=$1', [ex.id, A.hashPassword(pw)]);
      await db.q('DELETE FROM sessions WHERE user_id=$1', [ex.id]);
    } else await db.q(`INSERT INTO users(email, name, password_hash, is_platform_admin) VALUES (lower($1),$2,$3,true)`, [email, name || 'Administrator', A.hashPassword(pw)]);
    console.log(`Administrator: ${email}\nStartpasswort: ${pw}\n(Beim ersten Login muss ein eigenes Passwort gewählt werden.)`);
  } else if (cmd === 'reset-password' && email) {
    const pw = A.tempPassword();
    const r = await db.q(`UPDATE users SET password_hash=$2, must_change_pw=true, failed_logins=0, locked_until=NULL, totp_enabled=false, totp_secret=NULL, totp_last_step=NULL
                          WHERE lower(email)=lower($1) RETURNING id`, [email, A.hashPassword(pw)]);
    if (!r.rows.length) { console.error('Zugang nicht gefunden.'); process.exitCode = 1; }
    else { await db.q('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]); console.log(`Neues Startpasswort für ${email}: ${pw}`); }
  } else {
    console.log('Befehle:\n  create-admin <email> "<Name>"\n  reset-password <email>');
  }
  await db.pool.end();
}
main().catch(e => { console.error(e); process.exit(1); });
