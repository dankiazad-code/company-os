'use strict';
// Push-Nachrichten an die Handy-App (Web Push, kostenlos, verschlüsselt). notify() legt nur in die Warteschlange,
// verschickt wird erst nach Abschluss der Transaktion. Auf dem Sperrbildschirm stehen keine Kundennamen oder Beträge.
const webpush = require('web-push');
const db = require('./db');

// Nur echte Push-Dienste: die Adresse kommt vom Browser und darf den Server nicht zu fremden Zielen schicken.
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
function validEndpoint(s) {
  try { const u = new URL(String(s)); return u.protocol === 'https:' && !u.port && !u.username && HOSTS.some(h => h.test(u.hostname)); } catch (_) { return false; }
}

async function notify(c, companyId, { title, body = '', url = '/app/', tag = '', userIds = null, exceptUserId = null }) {
  await c.query('INSERT INTO push_queue(company_id, tag, title, body, url, user_ids, except_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [companyId, tag, title, body, url, userIds, exceptUserId]);
}

async function keys() {
  const get = async () => (await db.q(`SELECT value FROM app_settings WHERE key='vapid'`)).rows[0]?.value;
  const v = await get();
  if (v) return v;
  await db.q(`INSERT INTO app_settings(key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
  return get();
}

async function subscribe({ user, company, host }, sub) {
  const k = (sub && sub.keys) || {}, len = s => Buffer.from(String(s || ''), 'base64url').length;
  if (!sub || !validEndpoint(sub.endpoint) || sub.endpoint.length > 1000 || len(k.p256dh) !== 65 || len(k.auth) !== 16) return false;
  // Absenderadresse, die Push-Dienste verlangen: die eigene Adresse von Company OS
  if (host && host.includes('.')) await db.q(`INSERT INTO app_settings(key, value) VALUES ('push_subject', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify('https://' + host)]);
  await db.q(`INSERT INTO push_subscriptions(endpoint, p256dh, auth, user_id, company_id) VALUES ($1,$2,$3,$4,$5)
              ON CONFLICT (endpoint) DO UPDATE SET p256dh=$2, auth=$3, user_id=$4, company_id=$5`, [sub.endpoint, k.p256dh, k.auth, user.id, company.id]);
  return true;
}
const unsubscribe = (userId, endpoint) => db.q('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2', [String(endpoint || ''), userId]);

// Mehrere gleichartige Meldungen (z. B. eingelesene Aufträge) werden zu einer zusammengefasst
function bundle(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = JSON.stringify([r.company_id, r.tag || r.id, r.user_ids, r.except_user_id]);
    groups.set(k, [...(groups.get(k) || []), r]);
  }
  return [...groups.values()].map(g => (g.length === 1 ? g[0] : { ...g[0], title: g[0].tag === 'auftrag' ? `${g.length} neue Aufträge` : `${g.length} neue Nachrichten`, body: g[0].tag === 'chat' ? g[0].body : g.slice(0, 5).map(x => x.body).join(', ') + (g.length > 5 ? ' …' : ''), url: g[0].tag === 'chat' ? g[0].url : '/app/' }));
}

const sendReal = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
async function flush(send = sendReal) {
  const rows = (await db.q('DELETE FROM push_queue RETURNING *')).rows.filter(r => Date.now() - new Date(r.created_at) < 864e5).sort((a, b) => a.id - b.id);
  if (!rows.length) return 0;
  const v = await keys();
  const subject = (await db.q(`SELECT value FROM app_settings WHERE key='push_subject'`)).rows[0]?.value || 'mailto:push@example.com';
  let sent = 0;
  for (const m of bundle(rows)) {
    const subs = (await db.q(
      `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id=s.user_id AND u.active
        WHERE s.company_id=$1 AND (u.is_platform_admin OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=s.user_id AND m.company_id=s.company_id))
          AND ($2::uuid[] IS NULL OR s.user_id = ANY($2)) AND ($3::uuid IS NULL OR s.user_id <> $3)`, [m.company_id, m.user_ids, m.except_user_id])).rows;
    const payload = JSON.stringify({ title: m.title, body: m.body, url: m.url, tag: m.tag });
    await Promise.all(subs.map(async s => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 12 * 3600, timeout: 10e3, vapidDetails: { subject, publicKey: v.publicKey, privateKey: v.privateKey } });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await db.q('DELETE FROM push_subscriptions WHERE endpoint=$1', [s.endpoint]); // App entfernt oder Erlaubnis entzogen
        else console.error('[push]', e.statusCode || '', e.message);
      }
    }));
  }
  return sent;
}

module.exports = { notify, keys, subscribe, unsubscribe, flush, bundle, validEndpoint };
