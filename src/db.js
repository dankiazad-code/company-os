'use strict';
// Datenbankzugang und Migrationen.
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

// numeric als Zahl zurückgeben (Beträge sind numeric(12,2), passen sicher in double).
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://cos@localhost:5432/cos',
  max: Number(process.env.DB_POOL || 10),
});

const q = (text, params) => pool.query(text, params);

// Blockieren sich zwei Vorgänge gegenseitig (40P01), läuft der abgebrochene noch einmal
async function tx(fn) {
  try { return await once(fn); } catch (e) { if (e.code !== '40P01') throw e; return once(fn); }
}
async function once(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    c.release();
  }
}

async function migrate() {
  await q(`CREATE TABLE IF NOT EXISTS schema_version (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const dir = path.join(__dirname, '..', 'db');
  const files = fs.readdirSync(dir).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
  const done = new Set((await q('SELECT file FROM schema_version')).rows.map(r => r.file));
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    await tx(async c => {
      await c.query(sql);
      await c.query('INSERT INTO schema_version(file) VALUES ($1)', [f]);
    });
    console.log('[db] Migration angewendet:', f);
  }
}

module.exports = { pool, q, tx, migrate };
