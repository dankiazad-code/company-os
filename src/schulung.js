'use strict';
// Schulungen: Text in Schritten, wahlweise mit eigenem Video, und Nachweis je Person. Eingebunden unter /api/team/trainings.
// Videos liegen als Dateien in MEDIA_DIR, nicht in der Datenbank, und werden nur an angemeldete Personen der Firma ausgeliefert.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const db = require('./db');
const ops = require('./ops');
const { people, manager } = require('./team');
const { UserError } = ops;

const DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, '..', 'media'));
const MAX_FILE = Number(process.env.VIDEO_MAX_MB || 300) * 1048576;
const MAX_TOTAL = Number(process.env.VIDEO_TOTAL_MB || 5000) * 1048576; // je Firma
const TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const mb = n => Math.round(n / 1048576);

// Startvorlagen als Entwürfe. Bewusst allgemein; der Inhaber ergänzt die Regeln seines Betriebs, bevor er sie freigibt.
const TEMPLATES = [
  { title: 'Dein erster Tag', summary: 'Ansprechpartner, Wege und Zugänge', body: 'Melde dich bei [Name eintragen] im Büro.\nLass dir Umkleide, Pausenraum, Notausgänge und Erste-Hilfe-Kasten zeigen.\nMelde dich am Handy in Company OS an und lege dein eigenes Passwort fest.\nSchau unter „Schichtplan“ nach, wann du eingeteilt bist.' },
  { title: 'Ware annehmen und einlagern', summary: 'Vom Lkw bis ins Regal', body: 'Vergleiche Lieferschein und Bestellung, bevor du abladen lässt.\nPrüfe die Ware auf Bruch, Nässe und beschädigte Verpackung. Beschädigte Ware stellst du zur Seite und meldest sie.\nLies Charge und Mindesthaltbarkeitsdatum von der Ware ab, nicht vom Lieferschein.\nBuche den Wareneingang in Company OS mit Menge, Charge, Datum und Lagerplatz.\nStelle die Ware genau auf den gebuchten Platz.' },
  { title: 'Bestellung packen und übergeben', summary: 'Entnehmen, prüfen, Lieferschein, Fahrer', body: 'Öffne den Auftrag und geh zum angezeigten Lagerplatz.\nNimm genau die angezeigte Charge. Sie läuft zuerst ab.\nZähle nach und bestätige die Entnahme.\nErstelle den Lieferschein und lege ihn der Ware bei.\nBuche die Übergabe erst, wenn der Fahrer die Ware wirklich übernommen hat.' },
];

const router = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const ctxOf = req => ({ company: req.company, user: req.user, ip: req.ip });
const needManager = req => { if (!manager(req)) throw new UserError('Das darf nur der Inhaber der Firma.', 403); };
const remove = f => (f ? fs.promises.unlink(path.join(DIR, path.basename(f))).catch(() => {}) : null);

async function get(c, req) {
  const t = (await c.query('SELECT * FROM trainings WHERE id::text=$1 AND company_id=$2', [req.params.id, req.company.id])).rows[0];
  if (!t || (!t.published && !manager(req))) throw new UserError('Schulung nicht gefunden.', 404);
  return t;
}
function clean(b) {
  const t = { title: ops.str(b.title, 150), summary: ops.str(b.summary, 300), body: ops.str(b.body, 10000), required: !!b.required, published: !!b.published };
  if (!t.title) throw new UserError('Bitte einen Titel eingeben.');
  return t;
}

router.get('/', wrap(async (req, res) => {
  const mgr = manager(req), cid = req.company.id;
  const rows = (await db.q(`SELECT id, title, summary, body, required, published, revision, video_file IS NOT NULL AS video, video_size FROM trainings WHERE company_id=$1 AND (published OR $2) ORDER BY created_at, id`, [cid, mgr])).rows;
  const done = (await db.q(`SELECT d.training_id, d.user_id, d.done_at FROM training_done d JOIN trainings t ON t.id=d.training_id AND t.revision=d.revision WHERE t.company_id=$1 AND ($2 OR d.user_id=$3)`, [cid, mgr, req.user.id])).rows;
  for (const t of rows) {
    const d = done.filter(x => x.training_id === t.id);
    t.done_at = d.find(x => x.user_id === req.user.id)?.done_at || null;
    if (mgr) t.done = d.map(x => ({ user_id: x.user_id, at: x.done_at }));
  }
  res.json({ me: req.user.id, manager: mgr, trainings: rows, people: mgr ? (await people(db.pool, cid)).map(p => ({ id: p.id, name: p.name })) : [], maxMb: mb(MAX_FILE) });
}));
router.post('/', wrap(async (req, res) => {
  needManager(req);
  const t = clean(req.body || {});
  const id = await db.tx(async c => {
    const r = await c.query('INSERT INTO trainings(company_id,title,summary,body,required,published) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [req.company.id, t.title, t.summary, t.body, t.required, t.published]);
    await ops.audit(c, ctxOf(req), `Schulung „${t.title}“ angelegt`);
    return r.rows[0].id;
  });
  res.json({ id, message: t.published ? 'Schulung veröffentlicht.' : 'Schulung als Entwurf gespeichert.' });
}));
router.post('/templates', wrap(async (req, res) => {
  needManager(req);
  await db.tx(async c => {
    await c.query('SELECT 1 FROM companies WHERE id=$1 FOR UPDATE', [req.company.id]);
    if ((await c.query('SELECT 1 FROM trainings WHERE company_id=$1 LIMIT 1', [req.company.id])).rows.length) throw new UserError('Es gibt schon Schulungen.', 409);
    // now() ist in einer Transaktion immer gleich, clock_timestamp() hält die Reihenfolge
    for (const t of TEMPLATES) await c.query('INSERT INTO trainings(company_id,title,summary,body,created_at) VALUES ($1,$2,$3,$4,clock_timestamp())', [req.company.id, t.title, t.summary, t.body]);
    await ops.audit(c, ctxOf(req), 'Schulungsvorlagen eingefügt');
  });
  res.json({ message: 'Drei Vorlagen eingefügt. Bitte prüfen, ergänzen und dann veröffentlichen.' });
}));
router.put('/:id', wrap(async (req, res) => {
  needManager(req);
  const t = clean(req.body || {});
  await db.tx(async c => {
    const old = await get(c, req);
    await c.query('UPDATE trainings SET title=$2, summary=$3, body=$4, required=$5, published=$6, revision=revision+$7 WHERE id=$1', [old.id, t.title, t.summary, t.body, t.required, t.published, req.body.again ? 1 : 0]);
    await ops.audit(c, ctxOf(req), `Schulung „${t.title}“ geändert${req.body.again ? ' (alle bestätigen neu)' : ''}`);
  });
  res.json({ message: 'Schulung gespeichert.' });
}));
router.delete('/:id', wrap(async (req, res) => {
  needManager(req);
  const t = await db.tx(async c => {
    const old = await get(c, req);
    await c.query('DELETE FROM trainings WHERE id=$1', [old.id]);
    await ops.audit(c, ctxOf(req), `Schulung „${old.title}“ gelöscht`);
    return old;
  });
  await remove(t.video_file);
  res.json({ message: 'Schulung gelöscht.' });
}));
router.post('/:id/done', wrap(async (req, res) => {
  const t = await get(db.pool, req);
  if (!t.published) throw new UserError('Diese Schulung ist noch ein Entwurf.');
  // Bestätigt wird die Fassung, die die Person gesehen hat
  if (Number(req.body?.revision) !== t.revision) throw new UserError('Die Schulung wurde gerade geändert. Bitte noch einmal ansehen.', 409);
  await db.q('INSERT INTO training_done(training_id,user_id,revision) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [t.id, req.user.id, t.revision]);
  res.json({ message: 'Abgeschlossen.' });
}));

// ---------- Video ----------
const isVideo = (b, ext) => (ext === 'mp4' ? b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && b.toString('latin1', 8, 12) !== 'qt  ' : b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3);
router.post('/:id/video', wrap(async (req, res) => {
  needManager(req);
  const t = await get(db.pool, req);
  const ext = TYPES[String(req.get('content-type') || '').split(';')[0]];
  if (!ext) throw new UserError('Bitte ein Video als MP4 oder WebM hochladen.');
  const tooBig = () => new UserError(`Das Video ist zu groß (höchstens ${mb(MAX_FILE)} MB).`, 413);
  if (Number(req.get('content-length')) > MAX_FILE) throw tooBig();
  const used = (await db.q('SELECT COALESCE(sum(video_size),0)::bigint AS n FROM trainings WHERE company_id=$1 AND id<>$2', [req.company.id, t.id])).rows[0].n;
  await fs.promises.mkdir(DIR, { recursive: true });
  const name = `${crypto.randomUUID()}.${ext}`, file = path.join(DIR, name);
  let size = 0, head = Buffer.alloc(0);
  const check = new Transform({
    transform(chunk, _, cb) {
      size += chunk.length;
      if (head && head.length < 12) head = Buffer.concat([head, chunk.subarray(0, 12)]);
      if (head && head.length >= 12) { if (!isVideo(head, ext)) return cb(new UserError('Diese Datei ist kein MP4- oder WebM-Video.')); head = null; }
      if (size > MAX_FILE) return cb(tooBig());
      if (used + size > MAX_TOTAL) return cb(new UserError('Der Speicherplatz für Videos ist voll. Bitte alte Videos löschen.', 413));
      cb(null, chunk);
    },
    flush(cb) { cb(head ? new UserError('Diese Datei ist kein MP4- oder WebM-Video.') : null); },
  });
  let old;
  try {
    await pipeline(req, check, fs.createWriteStream(file, { flags: 'wx' }));
    old = await db.tx(async c => {
      const cur = (await c.query('SELECT video_file FROM trainings WHERE id=$1 AND company_id=$2 FOR UPDATE', [t.id, req.company.id])).rows[0];
      if (!cur) throw new UserError('Schulung nicht gefunden.', 404);
      await c.query('UPDATE trainings SET video_file=$2, video_size=$3 WHERE id=$1', [t.id, name, size]);
      await ops.audit(c, ctxOf(req), `Video zu „${t.title}“ hochgeladen`);
      return cur.video_file;
    });
  } catch (e) {
    await remove(name);
    if (req.aborted || e.code === 'ERR_STREAM_PREMATURE_CLOSE') return; // Verbindung ist weg, niemand wartet auf eine Antwort
    // Rest des Uploads nicht mehr lesen
    res.set('Connection', 'close');
    if (e.code === 'ENOSPC') throw new UserError('Auf dem Server ist kein Speicherplatz mehr frei.', 507);
    throw e;
  }
  await remove(old);
  res.json({ message: 'Video hochgeladen.' });
}));
router.delete('/:id/video', wrap(async (req, res) => {
  needManager(req);
  const t = await get(db.pool, req);
  await db.q(`UPDATE trainings SET video_file=NULL, video_size=0 WHERE id=$1`, [t.id]);
  await remove(t.video_file);
  res.json({ message: 'Video entfernt.' });
}));
router.get('/:id/video', (req, res, next) => {
  get(db.pool, req).then(t => {
    if (!t.video_file) throw new UserError('Kein Video vorhanden.', 404);
    // sendFile beantwortet Teilabfragen; ohne sie spielt Safari Videos nicht ab
    res.sendFile(path.basename(t.video_file), { root: DIR, cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600' } }, e => {
      if (e && !res.headersSent) next(new UserError('Die Videodatei fehlt auf dem Server.', 404));
    });
  }).catch(next);
});

// Dateien ohne Schulung entfernen, z. B. nach dem Löschen einer Firma. Frische Dateien können noch im Upload sein.
async function cleanFiles() {
  const files = await fs.promises.readdir(DIR).catch(() => []);
  const mine = files.filter(f => /^[0-9a-f-]{36}\.(mp4|webm)$/.test(f));
  if (!mine.length) return;
  const used = new Set((await db.q('SELECT video_file FROM trainings WHERE video_file IS NOT NULL')).rows.map(r => r.video_file));
  for (const f of mine) {
    if (used.has(f)) continue;
    const st = await fs.promises.stat(path.join(DIR, f)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 864e5) await remove(f);
  }
}

module.exports = { router, cleanFiles, DIR, TEMPLATES };
