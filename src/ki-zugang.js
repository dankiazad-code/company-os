'use strict';
// Zugang zum KI-Dienst (Claude API von Anthropic), gemeinsam für Assistent und Chatbot.
// Drei Sperren vor jedem Aufruf: Schlüssel auf dem Server, Freigabe der Firma, Monatslimit.
const Anthropic = require('@anthropic-ai/sdk');
const { tx, q } = require('./db');
const { UserError } = require('./ops');

const DEFAULT_MODEL = 'claude-opus-5-6';
// US-Dollar je 1 Mio. Token: Eingabe, Ausgabe, aus dem Zwischenspeicher gelesene Eingabe (Preisliste Stand 12/2026)
const PRICES = {
  'claude-opus-5-6': [4, 20, 0.2],
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-sonnet-5-6': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
};
const UNKNOWN = [10, 50, 1]; // unbekanntes Modell lieber zu hoch als zu niedrig ansetzen

function config() {
  const limit = Number(process.env.AI_MONTHLY_LIMIT_USD || 10);
  return {
    ready: !!process.env.ANTHROPIC_API_KEY,
    model: process.env.AI_MODEL || DEFAULT_MODEL,
    limitUsd: limit >= 0 ? limit : 10,
  };
}

// Warum die Firma den KI-Dienst gerade nicht nutzen darf (leer = darf)
function blockedReason(company) {
  if (!config().ready) return 'Der KI-Zugang ist auf diesem Server noch nicht eingerichtet.';
  if (!company.is_demo && !company.ai_live_ok_at) return 'Für echte Firmendaten ist der KI-Dienst noch nicht freigegeben. Bis dahin funktioniert er nur in der Beispielfirma und der Musterfirma.';
  return '';
}

function costOf(model, u = {}) {
  const [i, o, r] = PRICES[String(model).replace(/-\d{8}$/, '')] || UNKNOWN;
  return ((u.input_tokens || 0) * i + (u.cache_creation_input_tokens || 0) * i * 2 + (u.cache_read_input_tokens || 0) * r + (u.output_tokens || 0) * o) / 1e6;
}
// Springt bei einer Ablehnung ein Ersatzmodell ein, zählt jeder Versuch mit seinem eigenen Preis
function billed(msg, asked) {
  const parts = msg.usage?.iterations?.length ? msg.usage.iterations : [{ ...msg.usage, model: msg.model }];
  return {
    cost: parts.reduce((s, p) => s + costOf(p.model || msg.model || asked, p), 0),
    input: parts.reduce((s, p) => s + (p.input_tokens || 0) + (p.cache_read_input_tokens || 0) + (p.cache_creation_input_tokens || 0), 0),
    output: parts.reduce((s, p) => s + (p.output_tokens || 0), 0),
  };
}

const MONTH = `date_trunc('month', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin'`;
async function usage(db, companyId) {
  const r = (await db.query(`SELECT count(*)::int AS runs, COALESCE(sum(cost_usd),0) AS usd FROM ai_runs WHERE company_id=$1 AND created_at >= ${MONTH}`, [companyId])).rows[0];
  return { runs: r.runs, usd: Number(r.usd), limitUsd: config().limitUsd };
}

let client = null, clientKey = '';
function getClient() {
  const key = process.env.ANTHROPIC_API_KEY + '|' + (process.env.ANTHROPIC_BASE_URL || '');
  if (!client || clientKey !== key) { client = new Anthropic({ timeout: 90e3, maxRetries: 1 }); clientKey = key; }
  return client;
}

function explain(e) {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return ['zugang', 'Der KI-Dienst lehnt den Zugang ab. Bitte den Schlüssel auf dem Server prüfen.'];
  if (e instanceof Anthropic.RateLimitError) return ['ausgelastet', 'Der KI-Dienst nimmt gerade keine weiteren Anfragen an. Bitte in einer Minute erneut versuchen.'];
  if (e instanceof Anthropic.APIConnectionError) return ['verbindung', 'Der KI-Dienst ist gerade nicht erreichbar. Bitte später erneut versuchen.'];
  if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message)) return ['guthaben', 'Das Guthaben beim KI-Dienst ist aufgebraucht.'];
  if (e instanceof Anthropic.APIError && e.status >= 500) return ['stoerung', 'Der KI-Dienst hat gerade eine Störung. Bitte später erneut versuchen.'];
  return ['fehler', 'Der KI-Dienst konnte die Anfrage nicht verarbeiten.'];
}

// Der reine Aufruf, ohne Sperren und Verbuchung (sonst ask benutzen)
function send(params) {
  const { model } = config();
  // Ersatzmodell bei Fehlablehnungen; für Haiku gibt es das nicht
  const fallback = model.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
  return getClient().beta.messages.create({ model, ...fallback, ...params });
}

// Ein Aufruf: prüfen, Höchstkosten reservieren, senden, echte Kosten verbuchen.
// params wie bei messages.create (system, messages, max_tokens, output_config ...). Gibt { runId, message } zurück.
// Die Funktion darf nicht innerhalb einer Datenbank-Transaktion laufen, sie wartet auf das Netz.
async function ask({ company, user = null, purpose, params }) {
  const why = blockedReason(company);
  if (why) throw new UserError(why, 403);
  const { model, limitUsd } = config();
  // Bilder zählen nach Fläche, nicht nach Dateigröße: höchstens rund 5.000 Token je Bild
  let images = 0;
  const chars = JSON.stringify([params.system, params.messages, params.tools, params.output_config], (k, v) => (v && v.type === 'base64' && v.data ? (images++, '') : v)).length;
  const reserve = costOf(model, { input_tokens: chars / 2 + images * 5000, output_tokens: params.max_tokens });
  const runId = await tx(async c => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('ki:' || $1::text))`, [company.id]);
    const u = await usage(c, company.id);
    if (u.usd + reserve > limitUsd) throw new UserError('Das Monatslimit für den KI-Dienst ist erreicht. Ab dem nächsten Monat geht es weiter, oder der Administrator erhöht das Limit.', 429);
    return (await c.query(`INSERT INTO ai_runs(company_id, user_id, purpose, model, cost_usd) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [company.id, user ? user.id : null, purpose, model, reserve])).rows[0].id;
  });
  let message;
  try {
    message = await send(params);
  } catch (e) {
    const [code, text] = explain(e);
    // Nach einem Verbindungsabbruch ist offen, ob abgerechnet wurde: Reservierung stehen lassen
    await q(`UPDATE ai_runs SET status='fehler', error=$2, finished_at=now(), cost_usd=CASE WHEN $3 THEN cost_usd ELSE 0 END WHERE id=$1`, [runId, code, code === 'verbindung']);
    console.error('[KI]', code, e.status || '', e.request_id || e.requestID || '', e.name);
    throw new UserError(text, 502);
  }
  const b = billed(message, model);
  const bad = message.stop_reason === 'refusal' ? 'abgelehnt' : message.stop_reason === 'max_tokens' ? 'zu_lang' : message.stop_reason === 'schema_enforcement_failed' ? 'format' : null;
  await q(`UPDATE ai_runs SET status=$2, error=$3, model=$4, input_tokens=$5, output_tokens=$6, cost_usd=$7, finished_at=now() WHERE id=$1`,
    [runId, bad ? 'fehler' : 'fertig', bad, message.model || model, b.input, b.output, b.cost]);
  if (bad) throw new UserError({ abgelehnt: 'Der KI-Dienst hat diese Anfrage abgelehnt. Bitte von Hand bearbeiten.', zu_lang: 'Die Antwort des KI-Dienstes war zu lang. Bitte die Anfrage kürzen.', format: 'Die Antwort des KI-Dienstes war unvollständig. Bitte noch einmal versuchen.' }[bad], 502);
  return { runId, message };
}

const textOf = message => message.content.filter(b => b.type === 'text').map(b => b.text).join('');
const failRun = (runId, code) => q(`UPDATE ai_runs SET status='fehler', error=$2 WHERE id=$1`, [runId, code]);

module.exports = { config, blockedReason, usage, ask, send, billed, textOf, failRun };
