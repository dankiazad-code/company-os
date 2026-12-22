'use strict';
// Erfundene Schichten, Anträge und Schulungen für die Musterfirma. Die Personen heißen wie im Lager-Team.
const crypto = require('crypto');
const A = require('./auth');
const R = require('./team-regeln');
const { TEMPLATES } = require('./schulung');

async function seedTeam(c, ctx) {
  const cid = ctx.company.id, ids = {};
  for (const [key, name] of [['mira', 'Mira Kaya'], ['deniz', 'Deniz Aras'], ['nora', 'Nora Demir']]) {
    // Zufälliges Passwort, das niemand kennt: Anmelden geht erst nach „Neues Passwort“ durch den Inhaber.
    ids[key] = (await c.query('INSERT INTO users(email,name,password_hash) VALUES ($1,$2,$3) RETURNING id',
      [`${key}.${crypto.randomBytes(3).toString('hex')}@musterhandel.demo`, name, A.hashPassword(A.newToken())])).rows[0].id;
    await c.query(`INSERT INTO memberships(user_id,company_id,role) VALUES ($1,$2,'member')`, [ids[key], cid]);
    await c.query('INSERT INTO team_profiles(company_id,user_id,vacation_days) VALUES ($1,$2,28)', [cid, ids[key]]);
  }
  const today = R.today(), mo = R.monday(today);
  const add = async (who, day, start, end, area, published) => (await c.query(
    'INSERT INTO shifts(company_id,user_id,day,start_time,end_time,break_min,area,published) VALUES ($1,$2,$3,$4,$5,30,$6,$7) RETURNING id', [cid, ids[who] || null, day, start, end, area, published])).rows[0].id;
  const next = {};
  for (let w = 0; w < 2; w++) for (let i = 0; i < 5; i++) {
    const d = R.addDays(mo, w * 7 + i); if (R.holiday(d)) continue;
    const early = await add('mira', d, '06:00', '14:00', 'Wareneingang', true);
    const late = await add(w === 1 && i === 3 ? null : 'deniz', d, '10:00', '18:00', 'Kommissionierung', true);
    await add('nora', d, '08:00', '16:30', 'Versand', true);
    if (d > today && !next.early) { next.early = early; next.late = late; }
  }
  if (next.early) await c.query(`INSERT INTO shift_swaps(company_id,shift_id,from_user,to_user,return_shift_id,accepted_by,status) VALUES ($1,$2,$3,$4,$5,$4,'zugesagt')`, [cid, next.early, ids.mira, ids.deniz, next.late]);
  await c.query(`INSERT INTO absences(company_id,user_id,kind,from_date,to_date,status) VALUES ($1,$2,'urlaub',$3,$4,'beantragt')`, [cid, ids.nora, R.addDays(mo, 28), R.addDays(mo, 32)]);
  for (const [i, t] of TEMPLATES.entries()) {
    const body = t.body.replace('[Name eintragen]', 'Nora Demir');
    const id = (await c.query('INSERT INTO trainings(company_id,title,summary,body,published,created_at) VALUES ($1,$2,$3,$4,true,clock_timestamp()) RETURNING id', [cid, t.title, t.summary, body])).rows[0].id;
    for (const k of ['mira', 'deniz', 'nora'].slice(i)) await c.query('INSERT INTO training_done(training_id,user_id,revision) VALUES ($1,$2,1)', [id, ids[k]]);
  }
}
module.exports = { seedTeam };
