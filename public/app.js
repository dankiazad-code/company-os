(function () {
"use strict";
/* Company OS – Oberfläche. Alle Daten kommen vom Server; nichts wird im Browser gespeichert. */

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = n => (+n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const eur2 = n => (+n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const DAY = 864e5;
const D = s => new Date(s);
const fmtD = d => D(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtDs = d => D(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
const fmtT = d => D(d).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const now = () => new Date();
const daysSince = d => Math.floor((now() - D(d)) / DAY);

/* ---------- Server ---------- */
class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }
async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, {
      method, credentials: "same-origin",
      headers: { "X-COS": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (_) { throw new ApiError("Keine Verbindung zum Server. Bitte Internet prüfen.", 0, {}); }
  let data = {};
  try { data = await r.json(); } catch (_) {}
  if (!r.ok) {
    if (r.status === 401 && path !== "/api/auth/login") { showLogin(); }
    if (data.mustChangePw) { showPasswordChange(); }
    throw new ApiError(data.error || "Da ist etwas schiefgelaufen.", r.status, data);
  }
  return data;
}

/* ---------- Zustand ---------- */
let ME = null;           // { user, companies, companyId, mail }
let S = null;            // Stand der aktuellen Firma
let cur = "cockpit";
let filt = { q: "", stage: "Alle", doc: "Alle" };
let busy = false;

const isOwner = () => S && (S.role === "owner" || S.role === "admin");
const isGuest = () => !!ME?.user.isGuest; // Besucher der Demo
const cust = id => S.customers.find(c => c.id === id);
const custName = id => cust(id)?.name || "Gelöschter Kunde";
const flowOn = id => S.flowsOn[id] !== false;
const FLOWS = () => S.catalog.flows;
const PRESETS = () => S.catalog.presets;
const DUN = ["", "Zahlungserinnerung", "1. Mahnung", "2. Mahnung"];
const openOf = b => Math.max(0, Math.round((b.gross - b.paid) * 100) / 100);
const isOverdue = b => b.type === "Rechnung" && b.status === "offen" && b.due && now() > D(b.due);
// Positionen eines Belegs; ältere Belege haben nur die eine Leistung im Kopf.
const linesOf = b => b.lines?.length ? b.lines : [{ pos: 1, article_id: b.article_id, service: b.service, unit: b.unit, qty: b.qty, price: b.price, amount: b.amount, vat_rate: b.vat_rate }];
const wareOf = b => linesOf(b).filter(l => l.article_id);
const units = (unit, n) => `${(+n).toLocaleString("de-DE")} ${unit === "Karton" && +n !== 1 ? "Kartons" : unit}`;
// Grund, warum ein Auftrag noch nicht erledigt werden kann (null = darf erledigt werden)
function finishBlock(b) {
  if (!wareOf(b).length) return null;
  if (!LG) return "Versandstand wird geladen";
  const { dn } = lgTrace(b);
  if (!dn?.delivered_at) return "Erledigt erst nach Zustellung";
  if (dn.deviation === "offen") return "Erst Abweichung klären";
  return null;
}
function decisions() {
  const out = S.reorders.map(r => ({ kind: "reorder", r })), exp = S.expiring.filter(x => !x.seen_at);
  if (exp.length) out.unshift({ kind: "expiry", xs: exp }); // ein Eintrag für alle Chargen, damit nichts anderes verdrängt wird
  S.documents.filter(b => b.type === "Angebot" && b.status === "Entwurf").forEach(b => out.push({ kind: "offer", b }));
  S.documents.filter(b => S.billable.includes(b.id)).forEach(b => out.push({ kind: "bill", b }));
  // Zahlungserinnerungen gehen von selbst raus; nur ohne E-Mail-Adresse braucht es einen Brief
  S.documents.filter(b => b.dun_next > 1 || (b.dun_next === 1 && !cust(b.customer_id)?.email)).forEach(b => out.push({ kind: "dun", b }));
  if (isOwner()) S.rentDue.forEach(r => out.push({ kind: "rent", r }));
  return out;
}

/* ---------- Bestand und Nachbestellung ---------- */
const stockOf = id => S.stock.find(x => x.id === id);
// Lage eines Artikels in Worten; je kleiner die Zahl, desto dringender
function stockLevel(x) {
  if (x.available < 0) return [0, `es fehlen ${units(x.unit, -x.available)}`, "crit"];
  if (x.available === 0) return [1, "leer", "crit"];
  if (x.reorder_at === null) return [4, "ohne Meldebestand", ""];
  if (x.available > x.reorder_at) return [3, "genug da", "green"];
  return [2, "knapp", "warn"];
}
const stockLow = () => S.stock.filter(x => stockLevel(x)[0] < 3);
const paused = x => x.reorder_at !== null && x.paused_until && D(x.paused_until) > now();
function stockCard() {
  if (!S.stock.length) return "";
  const rows = S.stock.map(x => ({ x, l: stockLevel(x) })).sort((a, b) => a.l[0] - b.l[0] || a.x.sku.localeCompare(b.x.sku)), top = rows.slice(0, 8);
  return `<div class="card"><div class="toolbar"><div><h2>Lagerbestand</h2><p class="hint" style="margin:0">Verfügbar heißt: frei im Lager, abzüglich offener Aufträge. Knappes zuerst.</p></div><div style="flex:1"></div><a class="btn small" href="#lager">Zum Lager</a></div>
  <div class="tbl-wrap"><table><thead><tr><th>Artikel</th><th class="r">Verfügbar</th><th>Lage</th><th class="r">Unterwegs zu uns</th><th class="r">Nachbestellen ab</th></tr></thead><tbody>
  ${top.map(({ x, l }) => `<tr><td><b style="font-weight:500">${esc(x.name)}</b><br><span class="muted">${esc(x.sku)}</span></td><td class="r num"><b>${esc(units(x.unit, x.available))}</b></td><td><span class="pill ${l[2]}">${esc(l[1])}</span>${l[0] < 3 && x.inbound ? ` <span class="pill blue">bestellt</span>` : ""}</td><td class="r num">${x.inbound ? esc(units(x.unit, x.inbound)) : "–"}</td><td class="r num">${x.reorder_at === null ? "–" : esc(units(x.unit, x.reorder_at))}</td></tr>`).join("")}
  </tbody></table></div>${rows.length > top.length ? `<p class="note">und ${rows.length - top.length} weitere Artikel unter Lager & Versand</p>` : ""}</div>`;
}
function reorderItem(r) {
  const x = stockOf(r.article_id);
  return `<div class="item"><div class="grow"><b>${esc(units(x.unit, r.qty_units))} ${esc(x.name)} nachbestellen?</b><span>${esc(r.supplier)} · ${x.available < 0 ? `es fehlen ${esc(units(x.unit, -x.available))}` : `verfügbar ${esc(units(x.unit, x.available))}`}, Meldebestand ${x.reorder_at}${x.inbound ? ` · unterwegs ${x.inbound}` : ""}</span></div>
    <div class="row-actions"><button class="btn small" data-reno="${r.id}" type="button">Nicht nötig</button><button class="btn small primary" data-reok="${r.id}" type="button">Freigeben</button></div></div>`;
}
function reorderDialog(r) {
  const x = stockOf(r.article_id);
  lgDialog(`${esc(x.name)} nachbestellen`, "Legt die Einkaufsbestellung an. An den Lieferanten geht dabei noch nichts.",
    `<label class="fld full">Lieferant<input id="re-sup" value="${esc(r.supplier)}" autocomplete="off"></label>
     <label class="fld">Menge (${esc(x.unit)})<input id="re-qty" type="number" min="1" step="1" value="${r.qty_units}"></label><label class="fld">Erwartet am (falls bekannt)<input id="re-exp" type="date"></label>`,
    v => api("POST", `/api/lager/reorders/${r.id}/release`, { supplier: v("re-sup"), qty_units: +v("re-qty"), expected: v("re-exp") }), "Bestellung anlegen", false, d => poTextDialog(d.po));
}
// Fertiger Bestelltext. Abschicken tut ihn immer ein Mensch.
function poTextDialog(po) {
  const x = stockOf(po.article_id), mail = x.supplier === po.supplier ? x.supplier_email : "";
  const subject = `Bestellung ${po.no}`;
  const text = `Guten Tag,\n\nwir bestellen unter der Nummer ${po.no}:\n\n${units(x.unit, po.qty_units)} ${x.name} (unsere Artikelnummer ${x.sku})\n${po.expected ? `Gewünschter Liefertermin: ${fmtD(po.expected)}\n` : ""}\nBitte bestätigen Sie uns Preis und Liefertermin.\n\nViele Grüße\n${[S.company.name, S.company.street, [S.company.zip, S.company.city].filter(Boolean).join(" "), S.company.phone && "Tel. " + S.company.phone].filter(Boolean).join("\n")}`;
  modal(`<header><div><h2>${esc(po.no)} an ${esc(po.supplier)}</h2><div class="muted" style="font-size:12.5px">Die Bestellung ist hier angelegt, der Lieferant weiß noch nichts davon.</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><label class="fld">Bestelltext<textarea id="po-text" rows="13">${esc(text)}</textarea></label>${S.company.is_demo ? `<p class="note">In der Beispielfirma werden keine E-Mails verschickt.</p>` : mail ? "" : `<p class="note">Für ${esc(x.sku)} ist bei diesem Lieferanten keine E-Mail-Adresse hinterlegt. Eintragen kannst du sie unter Lager & Versand bei „Nachbestellen ab“.</p>`}</div>
  <footer><button class="btn" type="button" data-copy="po-text">Text kopieren</button>${!S.company.is_demo && mail ? `<button class="btn primary" type="button" id="po-mail">Im Mailprogramm öffnen</button>` : ""}</footer>`);
  $("#po-mail")?.addEventListener("click", () => { location.href = `mailto:${encodeURIComponent(mail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent($("#po-text").value)}`; });
}
function reorderRuleDialog(id) {
  const x = stockOf(id), last = LG.purchaseOrders.find(p => p.article_id === id);
  lgDialog(`${esc(x.name)} automatisch nachbestellen`, "Das System macht einen Vorschlag, du gibst ihn frei",
    `<label class="fld">Nachbestellen ab (${esc(x.unit)})<input id="rr-at" type="number" min="0" step="1" value="${x.reorder_at ?? ""}"></label><label class="fld">Übliche Bestellmenge (${esc(x.unit)})<input id="rr-qty" type="number" min="1" step="1" value="${x.reorder_qty ?? last?.qty_units ?? ""}"></label>
     <label class="fld">Lieferant<input id="rr-sup" value="${esc(x.supplier || last?.supplier || "")}" autocomplete="off"></label><label class="fld">E-Mail des Lieferanten (freiwillig)<input id="rr-mail" type="email" value="${esc(x.supplier_email)}" autocomplete="off"></label>
     ${x.reorder_at !== null ? `<label class="fld full" style="flex-direction:row;gap:8px;align-items:center"><input id="rr-off" type="checkbox"> Für diesen Artikel ausschalten</label>` : ""}
     <p class="note full" style="margin:0 0 8px">Gerechnet wird mit freier Ware minus offene Aufträge plus schon bestellte Ware. Jetzt: ${esc(units(x.unit, x.available + x.inbound))}.</p>`,
    v => api("POST", `/api/lager/articles/${id}/reorder`, v("rr-off") ? { off: true } : { reorder_at: v("rr-at"), reorder_qty: v("rr-qty"), supplier: v("rr-sup"), supplier_email: v("rr-mail") }), "Speichern");
}

/* ---------- Ablaufende Ware ---------- */
const WARN_DAYS = 30; // wie src/ablauf.js
const expLeft = x => x.days < 0 ? (x.days === -1 ? "seit gestern abgelaufen" : `seit ${-x.days} Tagen abgelaufen`) : x.days === 0 ? "läuft heute ab" : x.days === 1 ? "läuft morgen ab" : `noch ${x.days} Tage`;
const expQty = x => lgQty(x, x.stage === "abgelaufen" ? x.qty_base : x.free_base);
function expiryItem(xs) {
  const old = xs.filter(x => x.stage === "abgelaufen").length, x = xs[0], n = xs.length;
  const title = n === 1 ? `${esc(x.name)}: ${expLeft(x)}` : old === n ? `${n} Chargen sind abgelaufen` : old ? `${old} ${old === 1 ? "Charge" : "Chargen"} abgelaufen, ${n - old} ${n - old === 1 ? "läuft" : "laufen"} bald ab` : `${n} Chargen laufen bald ab`;
  return `<div class="item"><div class="grow"><b>${title}</b><span>${n === 1 ? `${esc(expQty(x))}${x.batch ? ` · Charge ${esc(x.batch)}` : ""}` : `${xs.slice(0, 2).map(y => `${esc(y.name)}${y.batch ? ` ${esc(y.batch)}` : ""}: ${expLeft(y)}`).join(" · ")}${n > 2 ? ` · und ${n - 2} weitere` : ""}`}</span></div><button class="btn small primary" data-expgo type="button">Ansehen</button></div>`;
}
function lgExpiryCard() {
  if (!flowOn(12) || !LG.articles.some(a => a.track_batch)) return "";
  const pill = { abgelaufen: "crit", dringend: "crit", bald: "warn" };
  return `<div class="card" id="ablauf" style="scroll-margin-top:64px"><div class="toolbar"><div><h2>Ablaufende Ware</h2><p class="hint" style="margin:0">Kürzestes Mindesthaltbarkeitsdatum zuerst. Abgelaufene Ware ist für Kunden gesperrt, bis du sie ausbuchst.</p></div><div style="flex:1"></div><button class="btn small" type="button" data-expdays>Vorwarnzeit</button></div>
  ${S.expiring.length ? `<div class="tbl-wrap"><table><thead><tr><th>Artikel</th><th>MHD</th><th>Haltbarkeit</th><th>Platz</th><th class="r">Menge</th><th><span class="sr">Aktionen</span></th></tr></thead><tbody>
  ${S.expiring.map((x, i) => { const held = x.stage === "abgelaufen" ? x.qty_base - x.free_base : 0; return `<tr><td><b style="font-weight:500">${esc(x.name)}</b><br><span class="muted">${esc(x.sku)}${x.batch ? ` · Charge ${esc(x.batch)}` : ""}</span></td><td class="num">${fmtD(x.best_before)}</td><td><span class="pill ${pill[x.stage]}">${expLeft(x)}</span>${x.seen_at ? `<br><span class="muted" style="font-size:12px">gesehen${x.seen_by ? ` von ${esc(x.seen_by)}` : ""}</span>` : ""}</td><td>${esc(x.places.map(p => p.code).join(", "))}</td>
    <td class="r num">${esc(expQty(x))}${held ? `<br><span class="pill crit">${esc(lgQty(x, held))} für Aufträge vorgesehen</span>` : ""}</td>
    <td class="r"><div class="row-actions">${x.stage !== "abgelaufen" && !x.seen_at ? `<button class="btn small" type="button" data-expseen="${i}">Gesehen</button>` : ""}${x.places.some(p => p.free_base >= x.per_unit) ? `<button class="btn small" type="button" data-expoff="${i}">Ausbuchen</button>` : ""}</div></td></tr>`; }).join("")}
  </tbody></table></div>` : `<div class="empty">Alles lange genug haltbar.</div>`}</div>`;
}
const expKey = x => ({ article_id: x.article_id, batch: x.batch, best_before: x.best_before });
function expWriteOffDialog(x) {
  if (lgNeedStaff()) return;
  const places = x.places.filter(p => p.free_base >= x.per_unit), free = p => Math.floor(p.free_base / x.per_unit);
  lgDialog(`${esc(x.name)} ausbuchen`, `${x.batch ? `Charge ${esc(x.batch)} · ` : ""}MHD ${fmtD(x.best_before)} · ${expLeft(x)}`,
    `<label class="fld">Von Platz<select id="xo-loc">${places.map(p => `<option value="${p.location_id}">${esc(p.code)} · ${esc(units(x.unit, free(p)))} frei</option>`).join("")}</select></label>
     <label class="fld">Menge (${esc(x.unit)})<input id="xo-qty" type="number" min="1" step="1" inputmode="numeric" value="${free(places[0])}"></label>
     <label class="fld">Was passiert mit der Ware?<select id="xo-why"><option value="">Bitte auswählen</option>${["Entsorgt", "Gespendet", "Zurück an den Lieferanten", "Personalverkauf"].map(w => `<option>${w}</option>`).join("")}</select></label>
     <label class="fld">Ausgebucht von<select id="xo-staff">${staffOpts()}</select></label>
     <p class="note full" style="margin:0">Die Menge verschwindet damit aus dem Bestand. Das lässt sich nicht zurücknehmen.</p>`,
    v => api("POST", "/api/lager/expiry/write-off", { ...expKey(x), location_id: v("xo-loc"), free_units: free(places.find(p => p.location_id === v("xo-loc"))), qty_units: +v("xo-qty"), reason: v("xo-why"), staff_id: v("xo-staff") }), "Ausbuchen");
  $("#xo-loc").addEventListener("change", e => { $("#xo-qty").value = free(places.find(p => p.location_id === e.target.value)); });
}
function expDaysDialog() {
  const arts = LG.articles.filter(a => a.track_batch);
  lgDialog("Vorwarnzeit einstellen", "Wie früh das System vor dem Ablauf warnt",
    `<label class="fld">Artikel<select id="xd-art">${arts.map(a => `<option value="${a.id}">${esc(a.sku)} · ${esc(a.name)}</option>`).join("")}</select></label>
     <label class="fld">Tage vor Ablauf<input id="xd-days" type="number" min="1" max="730" step="1" inputmode="numeric" placeholder="${WARN_DAYS}" value="${arts[0].warn_days ?? ""}"></label>
     <p class="note full" style="margin:0">Leer bedeutet ${WARN_DAYS} Tage. 7 Tage vor Ablauf und nach dem Ablauf kommt jeweils eine weitere Warnung.</p>`,
    v => api("POST", `/api/lager/articles/${v("xd-art")}/warn-days`, { days: v("xd-days") }), "Speichern");
  $("#xd-art").addEventListener("change", e => { $("#xd-days").value = lgArt(e.target.value).warn_days ?? ""; });
}

/* ---------- Icons, Ansichten ---------- */
const ic = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">${p}</svg>`;
const I = {
  cockpit: ic('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
  kunden: ic('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5.5 6.5-5.5s5.7 2.1 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.8.7 3 2.5 3.5 5.2"/>'),
  belege: ic('<path d="M6 2.5h9l4 4V21a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 21z"/><path d="M15 2.5V7h4M9 12h7M9 16h7"/>'),
  auto: ic('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>'),
  web: ic('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.6 5.7 3.6 9s-1.1 6.3-3.6 9c-2.5-2.7-3.6-5.7-3.6-9S9.5 5.7 12 3z"/>'),
  chat: ic('<path d="M4 4.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z"/><path d="M8 9h8M8 12.5h5"/>'),
  dsgvo: ic('<path d="M12 2.5 4 5.5v6c0 5 3.4 8.7 8 10 4.6-1.3 8-5 8-10v-6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>'),
  team: ic('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-3.6 3.8-5.5 7-5.5s6 1.9 7 5.5"/>'),
  set: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  konto: ic('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
  admin: ic('<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6"/>'),
  schicht: ic('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3M13 17h3"/>'),
  schulung: ic('<path d="M2.5 9 12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11v5c1.5 1.6 3.4 2.4 5.5 2.4s4-.8 5.5-2.4v-5M21.5 9v5.5"/>'),
  gewinn: ic('<path d="M4 20h16M7 16v-4M12 16V8M17 16V4"/>'),
  regal: ic('<path d="M4 3v18M20 3v18M4 8h16M4 14h16M4 20h16"/><path d="M7 5h4v3H7zM13 11h4v3h-4z"/>'),
  lager: ic('<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>'),
  touren: ic('<circle cx="6" cy="18.5" r="2.5"/><circle cx="18" cy="5.5" r="2.5"/><path d="M8.5 18.5H16a3.2 3.2 0 0 0 0-6.4H8a3.2 3.2 0 0 1 0-6.6h7.5"/>'),
  ki: ic('<path d="M4 5h16v11H10l-5 4v-4H4z"/><path d="M8 9h8M8 12h5"/>'),
};
function views() {
  const v = [
    { id: "cockpit", t: "Cockpit", sub: "Alles Wichtige auf einen Blick", ic: I.cockpit },
    { id: "kunden", t: "Kunden & Anfragen", sub: "Einmal erfasst, überall verfügbar", ic: I.kunden },
    { id: "belege", t: "Angebote & Rechnungen", sub: "Vom Angebot bis zum Geldeingang", ic: I.belege },
    { id: "lager", t: "Lager & Versand", sub: "Wareneingang, Bestand, Packen, Lieferschein, Übergabe", ic: I.lager },
    { id: "touren", t: "Touren", sub: "Lieferungen auf Fahrzeuge verteilen und an die Fahrer geben", ic: I.touren },
    { id: "regal", t: "Regalplätze vermieten", sub: "Belegung, Mietverträge und Monatsmiete", ic: I.regal },
    { id: "automatik", t: "Automatisierungen", sub: "Was ohne dich passiert, und der Postausgang", ic: I.auto },
    { id: "website", t: "Website-Formular", sub: "Anfragen von der Website landen direkt hier", ic: I.web },
    { id: "chatbot", t: "Website-Chatbot", sub: "Beantwortet Fragen von Besuchern und nimmt Anfragen auf", ic: I.chat },
    { id: "datenschutz", t: "Datenschutz", sub: "Auskunft, Löschung, Protokoll", ic: I.dsgvo },
    { sep: true },
    { id: "schichten", t: "Schichtplan & Urlaub", sub: "Schichten, Tausch, Urlaub und Krankmeldung", ic: I.schicht },
    { id: "schulung", t: "Schulungen", sub: "Einarbeitung mit kurzen Videos und Nachweis", ic: I.schulung },
    { id: "team", t: "Team & Zugänge", sub: "Wer sich anmelden darf", ic: I.team },
  ];
  // Mitarbeiter sehen den Assistenten erst, wenn er eingeschaltet ist
  if (isOwner() || S.ki) v.splice(3, 0, { id: "ki", t: "KI-Assistent", sub: "Anfragen beantworten und Angebote vorbereiten", ic: I.ki });
  if (isOwner()) v.push({ id: "portal", t: "Kundenportal", sub: "Kunden verfolgen ihre Lieferungen selbst", ic: I.kunden });
  if (S.role === "owner" && !isGuest()) v.splice(3, 0, { id: "gewinn", t: "Gewinn", sub: "Welche Kunden und Produkte am meisten bringen, nur für dich als Inhaber", ic: I.gewinn });
  if (isOwner()) v.push({ id: "einstellungen", t: "Firma & Preise", sub: "Firmendaten, Rechnungsangaben, Leistungen", ic: I.set });
  v.push({ id: "konto", t: "Mein Zugang", sub: "Passwort und Zwei-Faktor-Anmeldung", ic: I.konto });
  if (isGuest()) return v.filter(x => !x.sep && !["touren", "team", "website", "chatbot", "ki", "regal", "schichten", "schulung", "konto"].includes(x.id));
  if (ME?.user.isAdmin) v.push({ id: "admin", t: "Administration", sub: "Firmen und Inhaber-Zugänge anlegen", ic: I.admin });
  return v;
}
const stageLabel = s => ({ Lead: "Anfrage", Angebot: "Angebot", Auftrag: "Auftrag", Kunde: "Kunde" }[s] || s);
const stagePill = s => `<span class="pill ${s === "Lead" ? "blue" : s === "Angebot" ? "warn" : s === "Auftrag" ? "" : "green"}">${stageLabel(s)}</span>`;
function docPill(b) {
  if (b.status === "Entwurf") return `<span class="pill blue">Wartet auf Freigabe</span>`;
  if (isOverdue(b)) return `<span class="pill crit">Überfällig ${daysSince(b.due)} T${b.dun_hold ? " · Mahnstopp" : b.reminded ? " · " + (b.reminded === 1 ? "erinnert" : DUN[b.reminded]) : ""}</span>${b.paid > 0 ? `<br><span class="muted">${eur2(openOf(b))} offen</span>` : ""}`;
  if (b.type === "Rechnung" && b.status === "offen" && b.paid > 0) return `<span class="pill warn">Teilweise bezahlt</span><br><span class="muted">${eur2(openOf(b))} offen</span>`;
  const m = { abgelehnt: "crit", gesendet: "warn", angenommen: "green", bezahlt: "green", offen: "", "in Arbeit": "", erledigt: "green", storniert: "crit" };
  return `<span class="pill ${m[b.status] || ""}">${esc(b.status[0].toUpperCase() + b.status.slice(1))}</span>`;
}
function docAction(b) {
  const x = [];
  if (b.type === "Angebot" && b.status === "Entwurf") x.push(`<button class="btn small primary" data-act="release" data-id="${b.id}" type="button">Freigeben</button>`);
  if (b.type === "Angebot" && b.status === "gesendet") x.push(`<button class="btn small" data-act="accept" data-id="${b.id}" type="button">Angenommen</button>`, `<button class="btn small" data-act="decline" data-id="${b.id}" type="button">Abgelehnt</button>`);
  if (b.type === "Auftrag" && b.status === "in Arbeit") {
    const why = finishBlock(b);
    x.push(why ? `<span class="why">${why}</span>` : `<button class="btn small" data-act="finish" data-id="${b.id}" type="button">Erledigt</button>`);
  }
  if (b.type === "Rechnung" && b.status === "offen") {
    if (b.dun_next) x.push(`<button class="btn small primary" data-dun="${b.id}" type="button">${DUN[b.dun_next]}</button>`);
    x.push(`<button class="btn small" data-inv="${b.id}" type="button">Zahlung buchen</button>`);
  }
  if (b.type === "Rechnung" && b.status === "bezahlt") x.push(`<button class="btn small" data-inv="${b.id}" type="button">Zahlungen</button>`);
  if (b.type === "Auftrag" && wareOf(b).length) x.push(`<button class="btn small" data-ship="${b.id}" type="button">Versand</button>`);
  x.push(`<a class="btn small" href="/doc/${b.id}" target="_blank" rel="noopener">Ansehen</a>`);
  return x.join(" ");
}

/* ---------- Cockpit ---------- */
function banner() {
  const out = [];
  if (isGuest()) out.push(`<div class="banner"><b>Demo:</b> Alle Daten sind erfunden. Bitte tragen Sie nichts Echtes ein. Es werden keine E-Mails verschickt, nach 7 Tagen wird alles gelöscht.</div>`);
  else if (S.company.is_demo) out.push(`<div class="banner"><b>Beispielfirma:</b> Alle Daten sind erfunden. E-Mails werden hier nie verschickt.</div>`);
  if (!S.company.setup_done && isOwner()) out.push(`<div class="banner"><b>Noch nicht eingerichtet.</b> Firmendaten, Branche und Preise dauern etwa fünf Minuten. <button class="btn small primary" type="button" data-wizard>Einrichtung starten</button></div>`);
  return out.join("");
}
function guide() {
  if (isGuest()) return "";
  const d = S.documents;
  const has = {
    firma: S.company.setup_done, svc: S.services.length > 0, kunde: S.customers.length > 0,
    angebot: d.some(b => b.type === "Angebot" && b.status !== "Entwurf"), auftrag: d.some(b => b.type === "Auftrag"),
    rechnung: d.some(b => b.type === "Rechnung"), bezahlt: d.some(b => b.status === "bezahlt"),
  };
  const steps = [
    ["firma", "Firma einrichten", "„Einrichtung starten“ oben"],
    ["svc", "Leistungen und Preise", "Teil der Einrichtung"],
    ["kunde", "Ersten Kunden anlegen", "„+ Neuer Kunde“ mit gewünschter Leistung"],
    ["angebot", "Angebot freigeben", "Das System hat einen Entwurf vorbereitet"],
    ["auftrag", "Angebot annehmen", "Der Auftrag entsteht automatisch"],
    ["rechnung", "Auftrag erledigen", "Die Rechnung entsteht automatisch"],
    ["bezahlt", "Zahlung buchen", "Umsatz und Dankes-E-Mail laufen automatisch"],
  ];
  if (steps.every(([k]) => has[k])) return "";
  return `<div class="card"><h2>Erste Schritte</h2><p class="hint">Einmal durchklicken, dann siehst du, was das System alleine erledigt</p><ol class="guide">${steps.map(([k, t, dd], i) => `<li class="${has[k] ? "done" : ""}"><span class="s">${has[k] ? "✓" : i + 1}</span><div><b>${t}</b><span>${dd}</span></div></li>`).join("")}</ol></div>`;
}
function vCockpit() {
  const docs = S.documents;
  const open = docs.filter(b => b.type === "Rechnung" && b.status === "offen");
  const overdue = open.filter(isOverdue);
  const n = now(), mStart = new Date(n.getFullYear(), n.getMonth(), 1), pStart = new Date(n.getFullYear(), n.getMonth() - 1, 1);
  const paid = docs.filter(b => b.type === "Rechnung" && b.status === "bezahlt" && b.paid_at);
  const m = paid.filter(b => D(b.paid_at) >= mStart).reduce((a, b) => a + b.amount, 0);
  const prev = paid.filter(b => D(b.paid_at) >= pStart && D(b.paid_at) < mStart).reduce((a, b) => a + b.amount, 0);
  const leads30 = S.customers.filter(c => daysSince(c.created_at) <= 30).length;
  const offers = docs.filter(b => b.type === "Angebot" && ["gesendet", "angenommen", "abgelehnt"].includes(b.status));
  const won = offers.filter(b => b.status === "angenommen").length;
  const dec = decisions(), low = stockLow();
  return `${banner()}${guide()}
  <div class="grid ${S.stock.length ? "k5" : "k4"}">
    <div class="card kpi"><div class="label">Umsatz ${n.toLocaleDateString("de-DE", { month: "long" })} (netto)</div><div class="val num">${eur(m)}</div><div class="delta">Vormonat ${eur(prev)}</div></div>
    <div class="card kpi"><div class="label">Offene Rechnungen</div><div class="val num">${eur(open.reduce((a, b) => a + openOf(b), 0))}</div><div class="delta ${overdue.length ? "bad" : ""}">${open.length} offen, ${overdue.length} überfällig</div></div>
    <div class="card kpi"><div class="label">Neue Anfragen, 30 Tage</div><div class="val num">${leads30}</div><div class="delta up">${S.customers.length} Kunden insgesamt</div></div>
    <div class="card kpi"><div class="label">Abschlussquote</div><div class="val num">${offers.length ? Math.round(won / offers.length * 100) + " %" : "–"}</div><div class="delta">${won} von ${offers.length} Angeboten angenommen</div></div>
    ${S.stock.length ? `<a class="card kpi" href="#lager"><div class="label">Knappe Artikel</div><div class="val num">${low.length}</div><div class="delta ${low.some(x => !x.inbound) ? "bad" : low.length ? "" : "up"}">${low.length ? `${low.filter(x => x.inbound).length} davon schon bestellt` : `${S.stock.length} Artikel, nichts knapp`}</div></a>` : ""}
  </div>
  <div class="grid c21">
    <div class="card chart"><h2>Umsatz der letzten 12 Monate</h2><p class="hint">Bezahlte Rechnungen nach Zahlungsmonat, netto</p>${paid.length ? revChart(paid) : `<div class="empty">Sobald die erste Rechnung bezahlt ist, erscheint hier der Umsatzverlauf.</div>`}</div>
    <div class="card"><h2>Braucht deine Entscheidung</h2><p class="hint">Alles andere erledigt das System</p>
      <div class="decide">${dec.length ? dec.slice(0, 4).map(x => x.kind === "expiry" ? expiryItem(x.xs) : x.kind === "reorder" ? reorderItem(x.r) : x.kind === "offer"
        ? `<div class="item"><div class="grow"><b>Angebot ${esc(x.b.no)} freigeben</b><span>${esc(custName(x.b.customer_id))} · ${esc(x.b.service)} · ${eur(x.b.gross)}</span></div><button class="btn small primary" data-act="release" data-id="${x.b.id}" type="button">Freigeben</button></div>`
        : x.kind === "rent" ? `<div class="item"><div class="grow"><b>Regalmiete ${esc(x.r.months.join(", "))}</b><span>${esc(custName(x.r.customer_id))} · ${eur2(x.r.net)} netto</span></div><button class="btn small" data-rgbill="${x.r.id}" type="button">Prüfen</button></div>`
        : x.kind === "bill" ? `<div class="item"><div class="grow"><b>${esc(x.b.no)} berechnen</b><span>${esc(custName(x.b.customer_id))} · zugestellt, noch keine Rechnung</span></div><button class="btn small primary" data-act="finish" data-id="${x.b.id}" type="button">Rechnung erstellen</button></div>`
        : `<div class="item"><div class="grow"><b>${DUN[x.b.dun_next]} für ${esc(x.b.no)}?</b><span>${esc(custName(x.b.customer_id))} · ${eur2(openOf(x.b))} offen · ${daysSince(x.b.due)} Tage überfällig</span></div><button class="btn small" data-dun="${x.b.id}" type="button">Prüfen</button></div>`).join("") + (dec.length > 4 ? `<span class="muted" style="font-size:12.5px">und ${dec.length - 4} weitere unter ${[dec.slice(4).some(x => x.kind === "reorder") && "Lager & Versand", dec.slice(4).some(x => !["reorder", "rent"].includes(x.kind)) && "Angebote & Rechnungen", dec.slice(4).some(x => x.kind === "rent") && "Regalplätze vermieten"].filter(Boolean).join(" und ")}</span>` : "")
        : `<div class="empty">Nichts zu entscheiden.</div>`}</div></div>
  </div>
  ${stockCard()}
  <div class="grid c11">
    <div class="card"><h2>Pipeline</h2><p class="hint">Kunden nach Phase</p>${funnel()}</div>
    <div class="card"><h2>Zuletzt automatisch erledigt</h2><p class="hint">Live-Protokoll, für alle Nutzer gleich</p>${feed(7)}</div>
  </div>`;
}
function revChart(paid) {
  const W = 640, H = 230, L = 52, R = 12, T = 18, B = 30, n = now();
  const months = [...Array(12)].map((_, i) => ({ d: new Date(n.getFullYear(), n.getMonth() - 11 + i, 1), v: 0 }));
  paid.forEach(b => { const p = D(b.paid_at); const i = (p.getFullYear() - months[0].d.getFullYear()) * 12 + p.getMonth() - months[0].d.getMonth(); if (i >= 0 && i < 12) months[i].v += b.amount; });
  const max = Math.max(...months.map(x => x.v), 1) * 1.12;
  const steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000]; const step = steps.find(s => max / s <= 5) || 1e6; const top = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / top), bw = (W - L - R) / 12, MN = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const lab = v => v >= 1000 ? (v / 1000).toLocaleString("de-DE") + " T€" : v + " €";
  let g = ""; for (let v = 0; v <= top; v += step) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="var(--fg-3)">${lab(v)}</text>`;
  const bars = months.map((m, i) => {
    const last = i === 11, x = L + i * bw + bw * .18, w = bw * .64;
    return `<rect x="${x}" y="${y(m.v)}" width="${w}" height="${Math.max(0, y(0) - y(m.v))}" rx="4" fill="${last ? "var(--accent)" : "var(--line-2)"}"><title>${MN[m.d.getMonth()]}: ${eur(m.v)}</title></rect><text x="${x + w / 2}" y="${H - 10}" text-anchor="middle" font-size="11" fill="${last ? "var(--fg)" : "var(--fg-3)"}" font-weight="${last ? 600 : 400}">${MN[m.d.getMonth()]}</text>${last && m.v ? `<text x="${x + w / 2}" y="${y(m.v) - 7}" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--fg)">${esc(eur(m.v))}</text>` : ""}`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Umsatz der letzten 12 Monate">${g}${bars}</svg>`;
}
function funnel() {
  const st = ["Lead", "Angebot", "Auftrag", "Kunde"], n = st.map(s => S.customers.filter(c => c.stage === s && !c.anonymized).length), mx = Math.max(...n, 1);
  if (!S.customers.length) return `<div class="empty">Noch keine Kunden. Lege oben rechts den ersten an.</div>`;
  return `<div class="funnel">${st.map((s, i) => `<div class="row"><span>${["Anfragen", "Angebote", "Aufträge", "Kunden"][i]}</span><div class="bar"><i style="width:${Math.max(n[i] ? 4 : 0, n[i] / mx * 100)}%;opacity:${1 - i * .18}"></i></div><b class="num" style="text-align:right">${n[i]}</b></div>`).join("")}</div>`;
}
function feed(n) {
  const items = S.log.slice(0, n);
  if (!items.length) return `<div class="empty">Noch nichts passiert. Leg einen Kunden an und schau hier zu.</div>`;
  return `<ul class="feed">${items.map(l => `<li><span class="ic ${l.human ? "h" : ""}">${l.human ? esc((l.by || "?")[0].toUpperCase()) : l.flow ? String(l.flow).padStart(2, "0") : "·"}</span><span class="t">${esc(l.text)}<small>${l.human ? esc(l.by ? l.by : "Manuell") : esc(FLOWS().find(f => f.id === l.flow)?.name || "System")}</small></span><time class="num">${WD[D(l.created_at).getDay()]} ${fmtDs(l.created_at)} ${fmtT(l.created_at)}</time></li>`).join("")}</ul>`;
}

/* ---------- Kunden ---------- */
function vKunden() {
  const q = filt.q.toLowerCase();
  const rows = S.customers.filter(c => (filt.stage === "Alle" || c.stage === filt.stage) && (!q || (c.name + c.contact + c.city + c.no + c.email).toLowerCase().includes(q)));
  const val = c => S.documents.filter(b => b.customer_id === c.id && b.type === "Rechnung" && b.status !== "storniert").reduce((a, b) => a + b.amount, 0);
  return `${banner()}<div class="card"><div class="toolbar"><input type="search" id="q" placeholder="Suchen nach Name, Ort, Nummer, E-Mail" value="${esc(filt.q)}" aria-label="Kunden suchen">
  <div class="tabs">${[["Alle", "Alle"], ["Lead", "Anfragen"], ["Angebot", "Angebote"], ["Auftrag", "Aufträge"], ["Kunde", "Kunden"]].map(([s, l]) => `<button type="button" data-stage="${s}" class="${filt.stage === s ? "on" : ""}">${l}</button>`).join("")}</div>
  <button class="btn primary" type="button" data-new="kunde">+ Neuer Kunde</button></div>
  <div class="tbl-wrap"><table><thead><tr><th>Nr.</th><th>Name</th><th>Ansprechpartner</th><th>Ort</th><th>Quelle</th><th>Phase</th><th class="r">Umsatz netto</th></tr></thead><tbody>
  ${rows.map(c => `<tr class="click" data-cust="${c.id}" tabindex="0"><td class="muted num">${esc(c.no)}</td><td><b style="font-weight:500">${esc(c.name)}</b>${c.anonymized ? ` <span class="pill">Kontaktdaten gelöscht</span>` : ""}</td><td>${esc(c.contact)}</td><td>${esc(c.city)}</td><td class="muted">${esc(c.source)}</td><td>${stagePill(c.stage)}</td><td class="r num">${val(c) ? eur(val(c)) : "–"}</td></tr>`).join("") || `<tr><td colspan="7" class="muted">${S.customers.length ? "Keine Treffer." : "Noch keine Kunden. Klick auf „+ Neuer Kunde“."}</td></tr>`}
  </tbody></table></div></div>`;
}

/* ---------- Belege ---------- */
function vBelege() {
  if (!LG && S.documents.some(b => b.type === "Auftrag" && b.status === "in Arbeit" && wareOf(b).length)) loadLager().catch(e => toast(e.message));
  const dq = (filt.dq || "").toLowerCase();
  const rows = S.documents.filter(b => (filt.doc === "Alle" || b.type === filt.doc || (filt.doc === "Offen" && ["offen", "Entwurf", "gesendet", "in Arbeit"].includes(b.status))) && (!dq || [b.no, custName(b.customer_id), b.customer_ref, ...linesOf(b).map(l => l.service)].join(" ").toLowerCase().includes(dq)));
  const n = now(), mm = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}`;
  const pm = new Date(n.getFullYear(), n.getMonth() - 1, 1), pmm = `${pm.getFullYear()}-${String(pm.getMonth() + 1).padStart(2, "0")}`;
  return `${banner()}<div class="card"><div class="toolbar"><div class="tabs">${[["Alle", "Alle"], ["Angebot", "Angebote"], ["Auftrag", "Aufträge"], ["Rechnung", "Rechnungen"], ["Storno", "Stornos"], ["Offen", "Offen"]].map(([s, l]) => `<button type="button" data-doc="${s}" class="${filt.doc === s ? "on" : ""}">${l}</button>`).join("")}</div>
  <input type="search" id="dq" placeholder="Nummer, Bestellnummer, Kunde oder Artikel" value="${esc(filt.dq || "")}" aria-label="Belege suchen" style="flex:1;min-width:180px"><button class="btn" type="button" data-new="angebot">+ Angebot</button><button class="btn" type="button" data-new="auftrag">+ Auftrag</button><button class="btn" type="button" data-new="import">Aufträge einlesen</button>
  <a class="btn" href="/api/export/invoices.csv?month=${pmm}" download>Export Vormonat</a><a class="btn" href="/api/export/invoices.csv?month=${mm}" download>Export ${n.toLocaleDateString("de-DE", { month: "long" })}</a></div>
  <div class="tbl-wrap"><table class="docs"><thead><tr><th>Beleg</th><th>Kunde</th><th>Leistung</th><th>Datum</th><th class="r">Brutto</th><th>Status</th><th></th></tr></thead><tbody>
  ${rows.map(b => `<tr><td class="num">${esc(b.no)}${b.customer_ref ? `<br><span class="muted">Best. ${esc(b.customer_ref)}</span>` : ""}</td><td>${esc(custName(b.customer_id))}</td><td class="muted what">${docLines(b)}</td><td class="num muted">${fmtD(b.date)}</td><td class="r num">${eur2(b.gross)}</td><td>${docPill(b)}</td><td class="r"><div class="row-actions">${docAction(b)}${docMore(b)}</div></td></tr>`).join("") || `<tr><td colspan="7" class="muted">Noch keine Belege. Sie entstehen automatisch, sobald du einen Kunden mit Leistung anlegst.</td></tr>`}
  </tbody></table></div><p class="note">Rechnungen lassen sich nicht löschen (GoBD), nur stornieren. Der Export ist eine CSV-Datei für die Steuerkanzlei. „Ansehen“ öffnet den Beleg zum Drucken oder Speichern als PDF.</p></div>`;
}
const docLines = b => linesOf(b).slice(0, 4).map(l => `<div>${esc(l.service)}${+l.qty !== 1 ? ` × ${(+l.qty).toLocaleString("de-DE")}` : ""}</div>`).join("") + (linesOf(b).length > 4 ? `<div>und ${linesOf(b).length - 4} weitere</div>` : "");
function docMore(b) {
  if (b.type === "Angebot" && ["Entwurf", "abgelehnt"].includes(b.status)) return ` <button class="btn small danger" data-act="delete" data-id="${b.id}" type="button">Löschen</button>`;
  if (((b.type === "Rechnung" && b.status === "offen") || (b.type === "Auftrag" && b.status === "in Arbeit" && !(LG?.picks || []).some(p => p.order_id === b.id && p.status !== "offen"))) && isOwner()) return ` <button class="btn small danger" data-act="cancel" data-id="${b.id}" type="button">Stornieren</button>`;
  return "";
}

/* ---------- Zahlungen und Mahnungen ---------- */
function invoiceDialog(b) {
  const off = b.status === "offen", last = b.dunnings[b.dunnings.length - 1], extra = last ? last.fee + last.interest : 0;
  const row = (k, v) => `<div class="drawer-row"><span>${k}</span><span>${v}</span></div>`;
  const today = now().toLocaleDateString("sv-SE");
  modal(`<header><div><h2>${esc(b.no)}</h2><div class="muted">${esc(custName(b.customer_id))} · ${eur2(b.gross)} · fällig ${fmtD(b.due)}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="iv-err" hidden></p>
  ${off ? `<div class="fgrid"><label class="fld">Betrag (€)<input id="iv-amount" type="number" min="0.01" step="0.01" inputmode="decimal" value="${openOf(b).toFixed(2)}"></label>
    <label class="fld">Eingegangen am<input id="iv-date" type="date" max="${today}" value="${today}"></label></div>
    <p class="note">Offen sind ${eur2(openOf(b))}.${extra > 0 ? ` Dazu wurden ${eur2(extra)} Gebühren und Zinsen angemahnt. Sobald der Rechnungsbetrag da ist, gilt die Rechnung als bezahlt.` : " Ein kleinerer Betrag wird als Teilzahlung gebucht."}</p>` : ""}
  ${b.payments.length ? `<h2 style="font-size:14px;margin:18px 0 6px">Zahlungen</h2>${b.payments.map(p => row(fmtD(p.paid_at), `${eur2(p.amount)}${isOwner() ? ` <button class="btn small danger" type="button" data-unpay="${p.id}">Zurücknehmen</button>` : ""}`)).join("")}` : ""}
  ${b.dunnings.length ? `<h2 style="font-size:14px;margin:18px 0 6px">Mahnungen</h2>${b.dunnings.map(x => row(`${DUN[x.level]} · ${fmtD(x.created_at)}`, `${eur2(x.open + x.fee + x.interest)}${x.mailed ? "" : " · als Brief"} <a class="btn small" href="/mahnung/${x.id}" target="_blank" rel="noopener">Ansehen</a>`)).join("")}` : ""}
  ${off ? `<h2 style="font-size:14px;margin:18px 0 6px">Mahnstopp</h2>${b.dun_hold ? `<p style="margin:0 0 8px">Diese Rechnung wird nicht gemahnt: ${esc(b.dun_hold_note)}</p><button class="btn small" type="button" id="iv-unhold">Mahnstopp aufheben</button>`
    : `<label class="fld">Grund, zum Beispiel Reklamation oder vereinbarte Ratenzahlung<input id="iv-note" maxlength="300" autocomplete="off"></label><button class="btn small" type="button" id="iv-hold">Nicht mehr mahnen</button>`}` : ""}
  </div><footer><button class="btn" type="button" data-close>${off ? "Abbrechen" : "Fertig"}</button>${off ? `<button class="btn primary" type="button" id="iv-pay">Zahlung buchen</button>` : ""}</footer>`);
  const go = fn => async ev => {
    ev.target.disabled = true;
    try { const r = await fn(); closeModal(); toast(r.message); await refresh(); } catch (e) { showErr("#iv-err", e.message); ev.target.disabled = false; }
  };
  const hold = f => go(() => api("POST", `/api/documents/${b.id}/hold`, f()));
  $("#iv-pay")?.addEventListener("click", go(() => api("POST", `/api/documents/${b.id}/payment`, { amount: +$("#iv-amount").value, date: $("#iv-date").value })));
  $("#iv-hold")?.addEventListener("click", hold(() => ({ hold: true, note: $("#iv-note").value })));
  $("#iv-unhold")?.addEventListener("click", hold(() => ({ hold: false })));
  document.querySelectorAll("#modalRoot [data-unpay]").forEach(x => x.addEventListener("click", go(() => api("DELETE", `/api/payments/${x.dataset.unpay}`))));
}
async function dunDialog(b) {
  let p;
  try { p = await api("GET", `/api/documents/${b.id}/dunning`); } catch (e) { toast(e.message); await refresh(); return; }
  modal(`<header><div><h2>${esc(p.subject)}</h2><div class="muted">${p.to ? `per E-Mail an ${esc(p.to)}` : "keine E-Mail hinterlegt, bitte als Brief schicken"}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="du-err" hidden></p>${p.warning ? `<div class="banner">${esc(p.warning)}</div>` : ""}<p style="white-space:pre-line;margin:0">${esc(p.body)}</p></div>
  <footer><button class="btn" type="button" id="du-more">Zahlung buchen oder Mahnstopp</button><button class="btn primary" type="button" id="du-go">${!p.to ? "Freigeben, Brief ansehen" : S.mail && !S.company.is_demo ? "Freigeben und senden" : "Freigeben, in den Postausgang"}</button></footer>`);
  $("#du-more").addEventListener("click", () => invoiceDialog(b));
  $("#du-go").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try {
      const r = await api("POST", `/api/documents/${b.id}/dunning`, { level: p.level });
      closeModal(); await refresh();
      if (p.to) toast(r.message);
      else modal(`<header><div><h2>Brief ist fertig</h2></div></header><div class="body"><p style="margin:0">Bitte ausdrucken und per Post schicken.</p></div><footer><button class="btn" type="button" data-close>Fertig</button><a class="btn primary" href="/mahnung/${r.dunningId}" target="_blank" rel="noopener">Brief öffnen</a></footer>`);
    } catch (e) { showErr("#du-err", e.message); ev.target.disabled = false; }
  });
}

/* ---------- Automatisierungen und Postausgang ---------- */
function vAuto() {
  const runs = id => S.log.filter(l => l.flow === id).length;
  const statusPill = o => ({ gesendet: `<span class="pill green">Gesendet${o.sent_at ? " " + fmtDs(o.sent_at) : ""}</span>`, wartet: `<span class="pill blue">Wird gesendet</span>`, fehler: `<span class="pill crit">Fehler</span>`, ohne_versand: `<span class="pill warn">Nicht versendet</span>` }[o.status]);
  const mailInfo = S.company.is_demo
    ? `In der Beispielfirma werden E-Mails nie verschickt. Sie stehen hier im Postausgang, damit man sieht, was rausgehen würde.`
    : S.mail ? `E-Mails werden automatisch über euren Mailserver verschickt.`
      : `<b>E-Mail-Versand ist noch nicht eingerichtet.</b> Das System erstellt jede E-Mail trotzdem und legt sie hier ab. Mit „Im Mailprogramm öffnen“ kannst du sie von Hand senden. Sobald der Mailserver eingetragen ist, gehen sie automatisch raus.`;
  return `${banner()}<div class="grid c21"><div class="card"><h2>Abläufe</h2><p class="hint">Jeder Ablauf reagiert auf Eingaben oder prüft alle 10 Minuten die Fristen. Einzeln schaltbar${isOwner() ? "" : " (nur der Inhaber)"}.</p>
  ${FLOWS().map(f => `<div class="flow"><span class="no num">${String(f.id).padStart(2, "0")}</span><div><b>${esc(f.name)}</b><span><em style="font-style:normal;color:var(--fg-3)">Wenn</em> ${esc(f.trig)} <em style="font-style:normal;color:var(--fg-3)">dann</em> ${esc(f.act)}</span></div><span class="runs num">${runs(f.id)}×</span><label class="switch"><input type="checkbox" data-flow="${f.id}" ${flowOn(f.id) ? "checked" : ""} ${isOwner() ? "" : "disabled"} aria-label="${esc(f.name)} aktiv"><i></i></label></div>`).join("")}
  </div>
  <div class="card"><h2>Protokoll</h2><p class="hint">Jede Aktion mit Zeitpunkt</p>${feed(16)}</div></div>
  <div class="card"><h2>Postausgang</h2><p class="hint">Alle E-Mails, die das System an Kunden erstellt hat</p>
  <p class="note" style="margin:0 0 12px">${mailInfo}</p>
  ${S.outbox.length ? `<div class="tbl-wrap"><table><thead><tr><th>Erstellt</th><th>An</th><th>Betreff</th><th>Status</th><th></th></tr></thead><tbody>
  ${S.outbox.map(o => `<tr class="click" data-mail="${o.id}" tabindex="0"><td class="num muted">${fmtDs(o.created_at)} ${fmtT(o.created_at)}</td><td>${esc(o.to_addr)}</td><td>${esc(o.subject)}</td><td>${statusPill(o)}</td><td class="r muted">Öffnen</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Noch keine E-Mails.</div>`}
  </div>`;
}
function showMail(o) {
  if (!o) return;
  const mailto = `mailto:${encodeURIComponent(o.to_addr)}?subject=${encodeURIComponent(o.subject)}&body=${encodeURIComponent(o.body)}`;
  const canManual = ["ohne_versand", "fehler"].includes(o.status) && !S.company.is_demo;
  modal(`<header><div><h2>${esc(o.subject)}</h2><div class="muted" style="font-size:12.5px">An ${esc(o.to_addr)} · erstellt ${fmtD(o.created_at)} ${fmtT(o.created_at)}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><div class="mail-body">${esc(o.body)}</div>${o.error ? `<p class="note">Hinweis: ${esc(o.error)}</p>` : ""}</div>
  <footer>${canManual ? `<a class="btn" href="${esc(mailto)}">Im Mailprogramm öffnen</a><button class="btn" type="button" id="mManual">Als gesendet markieren</button>${S.mail ? `<button class="btn" type="button" id="mRetry">Erneut senden</button>` : ""}` : ""}<button class="btn primary" type="button" data-close>Fertig</button></footer>`);
  $("#mManual")?.addEventListener("click", () => run(() => api("POST", `/api/outbox/${o.id}/manual`), "Als gesendet markiert.", true));
  $("#mRetry")?.addEventListener("click", () => run(() => api("POST", `/api/outbox/${o.id}/retry`), "Wird erneut gesendet.", true));
}

/* ---------- KI-Assistent ---------- */
// Eingaben liegen in KIV und nicht nur im Formular, damit das regelmäßige Neuladen nichts verwirft.
let KIV = null;
const kiUsable = () => KIV?.st && KIV.st.ready && KIV.st.on && !KIV.st.blocked;
function kiDraw() { if (cur === "ki") { const v = $("#view"); if (v) v.dataset.key = ""; render(); } }
async function loadKi() { const co = S.company.id, st = await api("GET", "/api/ki"); if (KIV?.co === co) { KIV.st = st; kiDraw(); } }
function kiOpen(cid) {
  const c = cust(cid);
  KIV = { co: S.company.id, st: KIV?.co === S.company.id ? KIV.st : null, cid, text: c?.note || "", sent: null, res: null };
  closeModal(); if (cur === "ki") { loadKi().catch(e => toast(e.message)); kiDraw(); } else location.hash = "#ki";
}
function vKi() {
  if (!KIV || KIV.co !== S.company.id) KIV = { co: S.company.id, st: null, cid: "", text: "", sent: null, res: null };
  if (!KIV.st) { loadKi().catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  const st = KIV.st;
  const what = `<p class="note">An den KI-Dienst gehen der Text der Anfrage ohne erkannte Namen, Adressen und Nummern, deine Artikel und Leistungen ohne Preise, der freie Bestand und der Stand der letzten Belege dieses Kunden. Der Dienst heißt Claude, Anbieter ist Anthropic in den USA. Company OS erkennt nicht jeden Namen. Sieh deshalb nach, was gesendet wird.</p>`;
  if (!kiUsable()) return `<div class="card ki-off"><h2>Kundenanfragen schneller beantworten</h2>
    <p>Du fügst die Anfrage eines Kunden ein. Der Assistent sucht die passenden Positionen aus deiner Preisliste, schreibt einen Antwortentwurf und sagt dir, was noch unklar ist. Du prüfst alles, erst dann entsteht ein Angebot oder eine E-Mail.</p>
    ${st.blocked ? `<p class="ki-warn"><b>Noch nicht nutzbar.</b> ${esc(st.blocked)}</p>` : isOwner() ? `${what}<button class="btn primary" type="button" id="kiOn">KI-Assistent einschalten</button>` : `<p class="ki-warn">Der Inhaber hat den Assistenten noch nicht eingeschaltet.</p>`}</div>`;
  const list = S.customers.filter(c => !c.anonymized);
  if (!list.some(c => c.id === KIV.cid)) KIV.cid = "";
  const c = cust(KIV.cid);
  return `<div class="grid c11 ki"><div class="card"><h2>Anfrage</h2><p class="hint">Aus E-Mail, WhatsApp oder vom Website-Formular</p>
    <p class="err" id="ki-err" role="alert" hidden></p>
    <label class="fld">Kunde<select id="ki-c" ${KIV.busy ? "disabled" : ""}><option value="">Bitte wählen</option>${list.map(x => `<option value="${x.id}" ${x.id === KIV.cid ? "selected" : ""}>${esc(x.name)} (${esc(x.no)})</option>`).join("")}</select></label>
    <label class="fld">Text der Anfrage<textarea id="ki-t" rows="10" maxlength="6000" ${KIV.busy ? "disabled" : ""}>${esc(KIV.text)}</textarea></label>
    ${c?.note && c.note !== KIV.text ? `<button class="linkbtn" type="button" id="kiNote">Notiz dieses Kunden einsetzen</button>` : ""}
    ${KIV.sent !== null ? `<h2 class="sec">${KIV.res ? "Das wurde gesendet" : "Das würde gesendet"}</h2><div class="mail-body" id="ki-sent">${esc(KIV.sent)}</div>` : ""}
    <div class="ki-act"><button class="btn primary" type="button" id="kiGo" ${KIV.busy ? "disabled" : ""}>${KIV.busy ? "Assistent liest die Anfrage …" : KIV.res ? "Neuen Vorschlag erstellen" : "Vorschlag erstellen"}</button><button class="btn" type="button" id="kiPrev" ${KIV.busy ? "disabled" : ""}>Zeigen, was gesendet wird</button></div>
    ${what}
    ${isOwner() ? `<p class="note">Diesen Monat: ${st.usage.runs} ${st.usage.runs === 1 ? "Vorschlag" : "Vorschläge"}, ${kiUsd(st.usage.usd)} von höchstens ${kiUsd(st.usage.limitUsd)}. <button class="linkbtn" type="button" id="kiOff">Assistent ausschalten</button></p>` : ""}</div>
  ${KIV.res ? kiResult(KIV.res) : `<div class="card"><h2>Vorschlag</h2><div class="empty" role="status">${KIV.busy ? "Das dauert meist unter einer Minute." : "Hier erscheinen Positionen, offene Punkte und der Antwortentwurf."}</div></div>`}</div>`;
}
const kiUsd = n => (+n || 0).toLocaleString("de-DE", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
function kiSum() { return KIV.res.lines.reduce((x, l) => x + Math.round((+l.qty || 0) * (+l.price || 0) * 100) / 100, 0); }
const kiStock = l => (l.stocked && +l.qty > l.free ? `<span class="ki-short">Nur ${esc(units(l.unit, l.free))} frei</span>` : "");
function kiResult(r) {
  const c = cust(r.cid), unused = S.services.filter(s => !r.lines.some(l => l.service_id === s.id));
  return `<div class="card" id="ki-res" tabindex="-1"><h2>Vorschlag für ${esc(c?.name || "")}</h2><p class="hint">Vom KI-Assistenten vorbereitet. Bitte prüfen, bevor du etwas auslöst.</p>
    <p>${esc(r.summary)}</p>
    ${r.warnings.length ? `<ul class="ki-warn">${r.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
    ${r.questions.length ? `<h2 class="sec">Noch zu klären</h2><ul class="ki-q">${r.questions.map(q => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
    <h2 class="sec">Positionen</h2>
    ${r.offerNo ? `<p class="ki-ok">Angebot ${esc(r.offerNo)} ist als Entwurf angelegt. <a href="#belege">Zu den Angeboten</a></p>` : `
    ${r.lines.map((l, i) => `<div class="ki-line" role="group" aria-label="${esc(l.name)}"><div class="n"><b>${esc(l.name)}</b>${l.hint ? `<small>${esc(l.hint)}</small>` : ""}<span id="ki-s${i}">${kiStock(l)}</span></div>
      <label class="fld">Menge (${esc(l.unit)})<input id="ki-q${i}" data-ki="${i}:qty" type="number" min="${l.stocked ? 1 : 0.01}" step="${l.stocked ? 1 : "any"}" inputmode="decimal" value="${esc(l.qty)}"></label>
      <label class="fld">Preis netto (€)<input id="ki-p${i}" data-ki="${i}:price" type="number" min="0" step="0.01" inputmode="decimal" value="${esc((+l.price).toFixed(2))}"></label>
      <button class="btn small" type="button" data-kidel="${i}" aria-label="${esc(l.name)} entfernen">Entfernen</button></div>`).join("") || `<p class="muted">Keine Position erkannt.</p>`}
    ${unused.length ? `<label class="fld">Position ergänzen<select id="ki-add"><option value="">Aus der Preisliste wählen</option>${unused.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>` : ""}
    ${r.lines.length ? `<p class="note" id="ki-sum">Summe netto ${eur2(kiSum())}. Die Preise stammen aus deiner Preisliste, soweit du sie nicht geändert hast.</p><button class="btn primary" type="button" id="kiOffer">Angebotsentwurf anlegen</button>` : ""}`}
    <h2 class="sec">Antwort an den Kunden</h2>
    ${r.replyMsg ? `<p class="ki-ok">${esc(r.replyMsg)} <a href="#automatik">Zum Postausgang</a></p>` : `
    <label class="fld">Betreff<input id="ki-sub" data-ki="subject" maxlength="200" value="${esc(r.subject)}"></label>
    <label class="fld">Text<textarea id="ki-body" data-ki="body" rows="11">${esc(r.body)}</textarea></label>
    <p class="note">Änderst du oben Mengen oder Positionen, passe auch den Text an. Grußformel und Firmenangaben ergänzt Company OS. ${c?.email ? `Empfänger: ${esc(c.email)}. ${S.mail && !S.company.is_demo ? "Die E-Mail geht nach dem Klick sofort raus." : "Die E-Mail wird nicht verschickt, sie liegt danach im Postausgang."}` : "Bei diesem Kunden ist keine E-Mail-Adresse hinterlegt."}</p>
    <div class="ki-act">${c?.email ? `<button class="btn primary" type="button" id="kiReply">${S.mail && !S.company.is_demo ? "Antwort senden" : "In den Postausgang legen"}</button>` : ""}<button class="btn" type="button" id="kiCopy">Text kopieren</button></div>`}</div>`;
}
async function kiGo() {
  if (KIV.busy) return;
  if (!KIV.cid) return showErr("#ki-err", "Bitte zuerst den Kunden wählen.");
  const my = KIV; // Firma oder Anfrage kann inzwischen gewechselt haben
  my.busy = true; my.res = null; my.sent = null; my.err = ""; kiDraw();
  try {
    const r = await api("POST", "/api/ki/vorschlag", { customerId: my.cid, text: my.text });
    my.res = { ...r, cid: my.cid }; my.sent = r.sent;
  } catch (e) { my.err = e.message; }
  my.busy = false;
  if (KIV !== my || cur !== "ki") return;
  await loadKi().catch(() => kiDraw());
  if (my.err) showErr("#ki-err", my.err); else $("#ki-res")?.focus();
}
async function kiClick(t) {
  const del = t.closest("[data-kidel]");
  if (del) { KIV.res.lines.splice(+del.dataset.kidel, 1); kiDraw(); return true; }
  const fail = e => showErr("#ki-err", e.message);
  switch (t.id) {
    case "kiOn": case "kiOff":
      try { await api("PUT", "/api/ki", { on: t.id === "kiOn" }); toast(t.id === "kiOn" ? "KI-Assistent ist eingeschaltet." : "KI-Assistent ist ausgeschaltet."); await refresh(); await loadKi(); } catch (e) { toast(e.message); }
      return true;
    case "kiNote": KIV.text = cust(KIV.cid)?.note || ""; KIV.sent = null; kiDraw(); return true;
    case "kiGo": await kiGo(); return true;
    case "kiPrev":
      if (!KIV.cid) { showErr("#ki-err", "Bitte zuerst den Kunden wählen."); return true; }
      try { const r = await api("POST", "/api/ki/vorschau", { customerId: KIV.cid, text: KIV.text }); KIV.sent = r.text; KIV.res = null; kiDraw(); } catch (e) { fail(e); }
      return true;
    case "kiOffer": case "kiReply": {
      const my = KIV, r = my.res; t.disabled = true;
      try {
        if (t.id === "kiOffer") { const x = await api("POST", `/api/ki/${r.runId}/angebot`, { lines: r.lines.map(l => ({ service_id: l.service_id, qty: +l.qty, price: l.price })) }); r.offerNo = x.no; toast(x.message); }
        else r.replyMsg = (await api("POST", `/api/ki/${r.runId}/antwort`, { subject: r.subject, body: r.body })).message;
        await refresh(true); kiDraw();
      } catch (e) { toast(e.message); t.disabled = false; }
      return true;
    }
    case "kiCopy": copyText(KIV.res.body); return true;
  }
  return false;
}
function kiInput(t) {
  if (t.id === "ki-t") { KIV.text = t.value; return; }
  const k = t.dataset.ki; if (!k || !KIV?.res) return;
  if (!k.includes(":")) { KIV.res[k] = t.value; return; }
  const [i, f] = k.split(":"); KIV.res.lines[i][f] = t.value;
  $("#ki-sum").textContent = `Summe netto ${eur2(kiSum())}. Die Preise stammen aus deiner Preisliste, soweit du sie nicht geändert hast.`;
  $(`#ki-s${i}`).innerHTML = kiStock(KIV.res.lines[i]);
}
function kiChange(t) {
  if (t.id === "ki-c") { const old = cust(KIV.cid)?.note || ""; KIV.cid = t.value; if (!KIV.text.trim() || KIV.text === old) KIV.text = cust(t.value)?.note || ""; KIV.sent = null; KIV.res = null; kiDraw(); }
  if (t.id === "ki-add" && t.value) {
    const s = S.services.find(x => x.id === t.value), my = KIV;
    const add = a => { my.res.lines.push({ service_id: s.id, name: s.name, unit: a ? a.unit : s.unit, qty: 1, price: s.price, stocked: !!a, free: Infinity, hint: "" }); kiDraw(); };
    const find = () => LG.articles.find(a => s.name === a.sku || s.name.startsWith(a.sku + " ·"));
    if (LG) add(find()); else api("GET", "/api/lager").then(x => { LG = x; add(find()); }).catch(e => toast(e.message));
  }
}
// Freigabe des KI-Dienstes für eine echte Firma (nur Plattform-Admin)
function kiLiveDialog(co) {
  if (co.ai_live_ok_at) {
    modal(`<header><div><h2>KI-Freigabe für ${esc(co.name)} zurücknehmen?</h2></div></header><div class="body"><p style="margin:0">Der KI-Dienst bekommt danach keine Daten dieser Firma mehr. Bereits gesendete Anfragen löscht das nicht.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="kl-off">Zurücknehmen</button></footer>`);
    $("#kl-off").addEventListener("click", async () => { try { await api("PUT", `/api/admin/companies/${co.id}/ki`, { on: false }); closeModal(); toast("Freigabe zurückgenommen."); loadAdmin(); } catch (e) { toast(e.message); } });
    return;
  }
  const points = ["Der Vertrag zur Auftragsverarbeitung mit Anthropic ist geprüft und gilt für diese Nutzung.", "Die Verarbeitung in den USA ist geprüft und zulässig.", "Der Inhaber der Firma ist einverstanden, und die Datenschutzerklärung nennt den KI-Dienst."];
  modal(`<header><div><h2>KI-Dienst für ${esc(co.name)} freigeben</h2><div class="muted" style="font-size:12.5px">Danach können echte Kundenanfragen an Claude (Anthropic, USA) gehen</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="kl-err" role="alert" hidden></p>${points.map(p => `<label class="check"><input type="checkbox" data-kl> <span>${p}</span></label>`).join("")}<p class="note">Der Inhaber schaltet den Assistenten danach selbst ein. Die Freigabe steht im Änderungsprotokoll der Firma.</p></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="kl-on">Freigeben</button></footer>`);
  $("#kl-on").addEventListener("click", async () => {
    if ([...document.querySelectorAll("[data-kl]")].some(x => !x.checked)) return showErr("#kl-err", "Bitte erst alle drei Punkte prüfen und bestätigen.");
    try { await api("PUT", `/api/admin/companies/${co.id}/ki`, { on: true, confirm: true }); closeModal(); toast("KI-Dienst ist freigegeben."); loadAdmin(); } catch (e) { showErr("#kl-err", e.message); }
  });
}

/* ---------- Website ---------- */
function vWebsite() {
  const url = `${location.origin}/f/${S.company.public_key}`;
  const embed = `<iframe src="${url}" style="width:100%;min-height:720px;border:0" title="Anfrage an ${esc(S.company.name)}"></iframe>`;
  return `${banner()}<div class="grid c21">
  <div class="browser"><div class="chrome"><i></i><i></i><i></i><span class="url">${esc(url)}</span></div>
    <iframe class="frame" src="/f/${esc(S.company.public_key)}" title="Anfrageformular"></iframe></div>
  <div class="card"><h2>So kommen Anfragen rein</h2><p class="hint">Das Formular links ist echt. Füll es aus wie ein Kunde, die Anfrage erscheint sofort unter Kunden.</p>
    <ol class="steps">${["Kunde füllt das Formular aus und stimmt der Speicherung zu", "Kunde wird mit Nummer und Einwilligung angelegt", "Eingangsbestätigung per E-Mail", "Mit gewählter Leistung: Angebotsentwurf aus der Preisliste", "Entwurf wartet im Cockpit auf deine Freigabe"].map(s => `<li class="done"><span class="s">✓</span><span>${s}</span><span></span></li>`).join("")}</ol>
    <h2 style="margin-top:18px">Link zum Formular</h2><p class="hint">Für E-Mail-Signatur, Google-Profil, WhatsApp oder Visitenkarte (QR)</p>
    <div class="copyline"><input readonly value="${esc(url)}" id="wUrl" aria-label="Link zum Formular"><button class="btn small" type="button" data-copy="wUrl">Kopieren</button></div>
    <h2 style="margin-top:18px">In die eigene Website einbauen</h2><p class="hint">Diesen Code an der gewünschten Stelle einfügen</p>
    <div class="copyline"><input readonly value="${esc(embed)}" id="wEmbed" aria-label="Einbettungscode"><button class="btn small" type="button" data-copy="wEmbed">Kopieren</button></div>
    <p class="note">Schutz vor Spam: Pro Absender höchstens 5 Anfragen in 10 Minuten, dazu ein unsichtbares Fangfeld für Bots.</p></div></div>`;
}

/* ---------- Website-Chatbot ---------- */
let CB = null, cbTopics = [];
const cbRow = (a = {}) => `<div class="cbrow"><label class="fld">Frage<input data-c="question" maxlength="200" value="${esc(a.question || "")}"></label>
  <label class="fld">Antwort<textarea data-c="answer" rows="3" maxlength="1200" placeholder="Ohne Antwort erscheint die Frage nicht im Chat">${esc(a.answer || "")}</textarea></label>
  <label class="fld">Andere Wörter dafür<input data-c="keywords" maxlength="400" value="${esc(a.keywords || "")}" placeholder="durch Komma getrennt"></label><button class="btn small" type="button" data-cbdel>Entfernen</button></div>`;
async function loadChatbot() {
  const co = S.company.id;
  try { const d = await api("GET", "/api/chatbot"); if (cur !== "chatbot" || S.company.id !== co) return; CB = d; CB.co = co; $("#view").dataset.key = ""; render(); } catch (e) { toast(e.message); }
}
function vChatbot() {
  if (!CB || CB.co !== S.company.id) { CB = null; loadChatbot(); return `<div class="card"><p class="hint">Wird geladen …</p></div>`; }
  const key = S.company.public_key, st = CB.settings, ro = isOwner() ? "" : "disabled";
  const code = `<script src="${location.origin}/chat.js" data-key="${key}" async></` + `script>`, link = `${location.origin}/c/${key}`;
  const sw = (id, on, t, sub, off) => `<div class="flow cbsw"><div><b>${t}</b><span>${sub}</span></div><label class="switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""} ${ro || (off ? "disabled" : "")} aria-label="${t}"><i></i></label></div>`;
  return `${banner()}<div class="grid c21"><div>
  <div class="card" id="cbForm"><h2>Einstellungen</h2>
    ${sw("cb-on", st.enabled, "Chat auf der Website zeigen", "Ausgeschaltet sieht ihn nur ihr hier in der Vorschau")}
    ${sw("cb-ai", st.ai_enabled, "Freie Antworten mit KI", CB.aiBlocked ? esc(CB.aiBlocked) : "Versteht auch frei formulierte Fragen und andere Sprachen, antwortet nur aus den Angaben unten. Fragen gehen dafür an Anthropic.", CB.aiBlocked && !st.ai_enabled)}
    <label class="fld">Begrüßung<input id="cb-greet" maxlength="300" value="${esc(st.greeting)}" placeholder="${esc(CB.defaultGreeting)}" ${ro}></label>
    <label class="fld">Link zu eurer Datenschutzerklärung<input id="cb-priv" maxlength="500" value="${esc(st.privacy_url)}" placeholder="https://" ${ro}></label>
    <h2 style="margin-top:18px">Antworten</h2><p class="hint">Der Chat sagt nur, was hier steht. Angebot, Preisfragen und Kontakt beantwortet er schon aus euren Firmendaten.</p>
    <div id="cb-rows">${CB.answers.map(cbRow).join("")}</div>
    ${isOwner() ? `<p class="err" id="cb-err" role="alert"></p><div class="cbbtns"><button class="btn" type="button" id="cb-add">Frage hinzufügen</button><button class="btn" type="button" id="cb-sug">Typische Fragen einfügen</button><button class="btn primary" type="button" id="cb-save">Speichern</button></div>` : ""}</div>
  <div class="card" style="margin-top:16px"><h2>Fragen ohne Antwort</h2><p class="hint">Das wollten Besucher wissen, und der Chat wusste es nicht. Nach 30 Tagen gelöscht.</p>
    ${CB.open.length ? CB.open.map(o => `<div class="cbopen"><span>${esc(o.text)}</span><small>${fmtD(o.created_at)}</small>${isOwner() ? `<button class="btn small" type="button" data-cbtake="${o.id}">Beantworten</button><button class="btn small" type="button" data-cbdrop="${o.id}">Löschen</button>` : ""}</div>`).join("") : `<p class="hint">Noch keine.</p>`}</div></div>
  <div><div class="browser"><div class="chrome"><i></i><i></i><i></i><span class="url">Vorschau</span></div><iframe class="frame" style="height:560px" src="/c/${esc(key)}" title="Vorschau des Chats"></iframe></div>
  <div class="card" style="margin-top:16px"><h2>In die Website einbauen</h2><p class="hint">Diese Zeile einmal auf der Website vor &lt;/body&gt; einfügen. Unten rechts erscheint dann der Chat.</p>
    <div class="copyline"><input readonly value="${esc(code)}" id="cbCode" aria-label="Einbettungscode"><button class="btn small" type="button" data-copy="cbCode">Kopieren</button></div>
    <h2 style="margin-top:18px">Direkter Link</h2><p class="hint">Für WhatsApp, E-Mail oder QR-Code, auch ohne Website</p>
    <div class="copyline"><input readonly value="${esc(link)}" id="cbLink" aria-label="Link zum Chat"><button class="btn small" type="button" data-copy="cbLink">Kopieren</button></div>
    <p class="note">Im Formular unter „Website-Formular“ erscheint der Chat von selbst, sobald er eingeschaltet ist.</p></div></div></div>`;
}
const cbRead = () => [...document.querySelectorAll("#cb-rows .cbrow")].map(r => Object.fromEntries([...r.querySelectorAll("[data-c]")].map(i => [i.dataset.c, i.value])));
async function cbClick(t) {
  const rows = $("#cb-rows");
  if (t.id === "cb-add") { rows.insertAdjacentHTML("beforeend", cbRow()); rows.lastElementChild.querySelector("input").focus(); return; }
  if (t.id === "cb-sug") {
    const have = new Set(cbRead().map(x => x.question)), add = CB.suggestions.filter(x => !have.has(x.question));
    rows.insertAdjacentHTML("beforeend", add.map(cbRow).join(""));
    toast(!add.length ? "Alle typischen Fragen sind schon da." : S.company.is_demo ? "Eingefügt, mit erfundenen Beispielantworten. Jetzt speichern." : "Eingefügt. Bitte die Antworten ausfüllen und speichern."); return;
  }
  if (t.closest("[data-cbdel]")) { t.closest(".cbrow").remove(); return; }
  const take = t.closest("[data-cbtake]"), drop = t.closest("[data-cbdrop]");
  if (take) { const o = CB.open.find(x => x.id === take.dataset.cbtake); cbTopics.push(o.id); rows.insertAdjacentHTML("beforeend", cbRow({ question: o.text })); take.closest(".cbopen").remove(); rows.lastElementChild.querySelector("textarea").focus(); return; }
  if (drop) { try { await api("DELETE", `/api/chatbot/open/${drop.dataset.cbdrop}`); drop.closest(".cbopen").remove(); } catch (e) { toast(e.message); } return; }
  if (t.id === "cb-save") {
    t.disabled = true;
    try {
      await api("PUT", "/api/chatbot", { enabled: $("#cb-on").checked, ai_enabled: $("#cb-ai").checked, greeting: $("#cb-greet").value, privacy_url: $("#cb-priv").value, answers: cbRead() });
      for (const id of cbTopics.splice(0)) await api("DELETE", `/api/chatbot/open/${id}`);
      toast("Gespeichert."); await loadChatbot();
    } catch (e) { $("#cb-err").textContent = e.message; t.disabled = false; }
  }
}

/* ---------- Datenschutz ---------- */
let dsSel = null, dsMsg = "";
function vDS() {
  const list = S.customers.filter(c => !c.anonymized);
  if (!dsSel || !cust(dsSel) || cust(dsSel).anonymized) dsSel = list[0]?.id || null;
  return `${banner()}<div class="grid c11">
   <div class="card"><h2>Rechte der Kunden</h2><p class="hint">Auskunft (Art. 15) und Löschung (Art. 17 DSGVO) auf Knopfdruck</p>
    ${list.length ? `<label class="fld">Kunde<select id="dsSel">${list.map(c => `<option value="${c.id}" ${c.id === dsSel ? "selected" : ""}>${esc(c.name)} (${esc(c.no)})</option>`).join("")}</select></label>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="/api/customers/${dsSel}/export" download>Auskunft herunterladen</a>${isOwner() ? `<button class="btn danger" data-erase type="button">Löschen …</button>` : ""}</div>` : `<div class="empty">Noch keine Kunden gespeichert.</div>`}
    ${dsMsg ? `<p class="note">${esc(dsMsg)}</p>` : ""}
    <h2 style="margin-top:22px">Wo die Daten liegen</h2>
    <p class="note" style="margin-top:4px">In der Datenbank dieses Servers. Jede Firma sieht nur ihre eigenen Daten. Anmeldung mit eigenem Passwort, auf Wunsch mit Zwei-Faktor-Code. Passwörter werden nur verschlüsselt gespeichert. Jede Änderung steht im Protokoll rechts.</p>
    <h2 style="margin-top:22px">Aufbewahrung</h2>
    <p class="note" style="margin-top:4px">Rechnungen 8 Jahre (§ 147 AO), sie können nicht gelöscht werden. Bei einer Löschanfrage werden dann nur die Kontaktdaten entfernt. Kunden ohne Belege werden vollständig gelöscht.</p>
   </div>
   <div class="card"><h2>Änderungsprotokoll</h2><p class="hint">Wer hat wann was getan${isOwner() ? "" : " (nur für den Inhaber sichtbar)"}</p>
    ${S.audit.length ? `<ul class="feed">${S.audit.slice(0, 25).map(a => `<li><span class="ic h">${esc((a.user_label || "?")[0].toUpperCase())}</span><span class="t">${esc(a.action)}<small>${esc(a.user_label)}</small></span><time class="num">${fmtDs(a.created_at)} ${fmtT(a.created_at)}</time></li>`).join("")}</ul>` : `<div class="empty">Keine Einträge.</div>`}</div>
  </div>`;
}
function eraseDialog() {
  const k = cust(dsSel); if (!k) return;
  const hasDocs = S.documents.some(b => b.customer_id === k.id);
  modal(`<header><div><h2>${esc(k.name)} löschen?</h2></div></header><div class="body"><p style="margin:0 0 8px">${hasDocs ? "Zu diesem Kunden gibt es Belege. Rechnungen müssen 8 Jahre aufbewahrt werden. Deshalb werden Ansprechpartner, E-Mail, Telefon und Notiz gelöscht, Name und Belege bleiben." : "Es gibt keine Belege. Der Kunde wird vollständig gelöscht."}</p><p class="note">Der Vorgang steht im Änderungsprotokoll und lässt sich nicht rückgängig machen.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="doErase">${hasDocs ? "Kontaktdaten löschen" : "Endgültig löschen"}</button></footer>`);
  $("#doErase").addEventListener("click", ev => { ev.target.disabled = true; run(async () => { const r = await api("POST", `/api/customers/${k.id}/erase`); dsMsg = r.mode === "deleted" ? `${k.name} wurde vollständig gelöscht.` : `Kontaktdaten von ${k.name} wurden gelöscht. Belege bleiben gesetzeskonform erhalten.`; dsSel = null; }, "Erledigt.", true); });
}

/* ---------- Team ---------- */
let TEAM = null;
async function loadTeam() { TEAM = (await api("GET", "/api/users")).users; render(); }
function vTeam() {
  if (!TEAM) { loadTeam().catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  const lastLogin = u => u.last_login_at ? `${fmtD(u.last_login_at)} ${fmtT(u.last_login_at)}` : "noch nie";
  return `<div class="card"><div class="toolbar"><div><h2>Zugänge für ${esc(S.company.name)}</h2><p class="hint" style="margin:0">Jede Person meldet sich mit eigener E-Mail und eigenem Passwort an</p></div><div style="flex:1"></div>${isOwner() ? `<button class="btn primary" type="button" id="addUser">+ Zugang anlegen</button>` : ""}</div>
  <div class="tbl-wrap"><table><thead><tr><th>Name</th><th>E-Mail</th><th>Rolle</th><th>Zuletzt angemeldet</th><th>Sicherheit</th><th></th></tr></thead><tbody>
  ${TEAM.map(u => `<tr><td><b style="font-weight:500">${esc(u.name)}</b>${u.id === ME.user.id ? ` <span class="pill">Du</span>` : ""}</td><td>${esc(u.email)}</td><td>${u.role === "owner" ? `<span class="pill blue">Inhaber</span>` : `<span class="pill">Mitarbeiter</span>`}</td><td class="muted num">${lastLogin(u)}</td><td>${u.must_change_pw ? `<span class="pill warn">Startpasswort</span>` : u.totp_enabled ? `<span class="pill green">Zwei-Faktor</span>` : `<span class="pill">Passwort</span>`}</td>
  <td class="r">${isOwner() && u.id !== ME.user.id ? `<div class="row-actions"><button class="btn small" type="button" data-ureset="${u.id}">Neues Passwort</button><button class="btn small" type="button" data-urole="${u.id}" data-to="${u.role === "owner" ? "member" : "owner"}">${u.role === "owner" ? "Zu Mitarbeiter" : "Zu Inhaber"}</button><button class="btn small danger" type="button" data-uremove="${u.id}">Entfernen</button></div>` : ""}</td></tr>`).join("")}
  </tbody></table></div>
  <p class="note"><b>Inhaber</b> verwalten Zugänge, Firmendaten, Preise und Automatisierungen und dürfen Daten löschen. <b>Mitarbeiter</b> arbeiten mit Kunden, Angeboten und Rechnungen.</p></div>`;
}
function credentialsModal(title, email, pw, extra, url = location.origin) {
  const text = `Adresse: ${url}\nE-Mail: ${email}\nStartpasswort: ${pw}`;
  modal(`<header><div><h2>${esc(title)}</h2><div class="muted" style="font-size:12.5px">Das Startpasswort wird nur jetzt angezeigt. Beim ersten Anmelden muss ein eigenes Passwort gewählt werden.</div></div></header>
  <div class="body"><div class="drawer-row"><span>Adresse</span><span style="overflow-wrap:anywhere;min-width:0;text-align:right">${esc(url)}</span></div><div class="drawer-row"><span>E-Mail</span><span>${esc(email)}</span></div><p class="fld" style="margin-top:12px">Startpasswort</p><div class="secret">${esc(pw)}</div>${extra || ""}</div>
  <footer><button class="btn" type="button" id="copyCred">Zugangsdaten kopieren</button><button class="btn primary" type="button" data-close>Fertig</button></footer>`);
  $("#copyCred").addEventListener("click", () => copyText(text));
}
function addUserDialog() {
  modal(`<header><div><h2>Zugang anlegen</h2><div class="muted" style="font-size:12.5px">Für eine Person, die mit ${esc(S.company.name)} arbeitet</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="u-err" hidden></p><label class="fld">Name<input id="u-name" autocomplete="off"></label><label class="fld">E-Mail (zum Anmelden)<input id="u-email" type="email" autocomplete="off"></label>
  <label class="fld">Rolle<select id="u-role"><option value="member">Mitarbeiter</option><option value="owner">Inhaber</option></select></label></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="u-save">Anlegen</button></footer>`);
  $("#u-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try {
      const email = $("#u-email").value.trim();
      const r = await api("POST", "/api/users", { name: $("#u-name").value, email, role: $("#u-role").value });
      await loadTeam();
      if (r.tempPassword) credentialsModal("Zugang angelegt", email, r.tempPassword);
      else { closeModal(); toast("Diese Person hat schon einen Zugang und kann jetzt auch diese Firma öffnen."); }
    } catch (e) { showErr("#u-err", e.message); ev.target.disabled = false; }
  });
}

/* ---------- Einstellungen ---------- */
function vSettings() {
  const c = S.company;
  const f = (id, label, val, extra = "") => `<label class="fld ${extra}">${label}<input id="s-${id}" value="${esc(val)}" autocomplete="off"></label>`;
  const bill = (id, label, step) => `<label class="fld">${label}<input id="b-${id}" type="number" min="0" step="${step}" value="${esc(c[id])}"></label>`;
  return `<div class="grid c11"><div class="card"><h2>Firmendaten</h2><p class="hint">Erscheinen auf Angeboten, Rechnungen und in E-Mails</p>
    <p class="err" id="s-err" hidden></p>
    <div class="form-grid">${f("name", "Firmenname *", c.name, "full")}${f("street", "Straße und Hausnummer", c.street, "full")}${f("zip", "PLZ", c.zip)}${f("city", "Ort", c.city)}${f("email", "E-Mail", c.email)}${f("phone", "Telefon", c.phone)}</div>
    <h2 style="margin-top:10px">Rechnungsangaben</h2><p class="hint">Pflicht für gültige Rechnungen (§ 14 UStG)</p>
    <div class="form-grid">${f("tax_no", "Steuernummer", c.tax_no)}${f("vat_id", "USt-IdNr.", c.vat_id)}${f("iban", "IBAN", c.iban)}${f("bank", "Bank", c.bank)}
    <label class="fld">Umsatzsteuer (%)<input id="s-vat_rate" type="number" min="0" max="30" step="0.5" value="${esc(c.vat_rate)}"></label>
    <label class="check full"><input type="checkbox" id="s-small" ${c.small_business ? "checked" : ""}> <span>Kleinunternehmer nach § 19 UStG (keine Umsatzsteuer auf Rechnungen)</span></label></div>
    <h2 style="margin-top:10px">Website und Bewertungen</h2><p class="hint">Für das Anfrageformular und die Dankes-E-Mail</p>
    ${f("website_hero", "Überschrift im Anfrageformular", c.website_hero || PRESETS()[c.preset]?.hero || "")}
    ${f("review_url", "Link zur Google-Bewertung (beginnt mit https://)", c.review_url)}
    <label class="fld">Branche<select id="s-preset">${Object.entries(PRESETS()).map(([k, p]) => `<option value="${k}" ${c.preset === k ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select></label>
    <button class="btn primary" type="button" id="saveCompany">Speichern</button></div>
  <div class="card"><h2>Leistungen und Preise</h2><p class="hint">Aus dieser Liste entstehen Angebote und das Auswahlfeld im Website-Formular. Preise netto.</p>
    <div class="svc-row muted" style="font-size:12px"><span>Leistung</span><span>Preis (€)</span><span>Einheit</span></div>
    <div id="svcList">${S.services.map((s, i) => svcRow(s, i)).join("")}</div>
    <div style="display:flex;gap:8px;margin-top:4px;flex-wrap:wrap"><button class="btn small" type="button" id="svcAdd">+ Leistung</button><button class="btn primary" type="button" id="saveSvc">Preisliste speichern</button></div>
    <p class="note">Leere Zeilen werden beim Speichern entfernt. Bereits erstellte Angebote und Rechnungen ändern sich dadurch nicht.</p></div>
  <div class="card"><h2>Zahlungsziel und Mahnungen</h2><p class="hint">Die Zahlungserinnerung geht von selbst raus, jede Mahnung erst nach deiner Freigabe</p>
    <p class="err" id="bl-err" hidden></p>
    <div class="form-grid">${bill("pay_days", "Zahlungsziel (Tage)", 1)}${bill("dun_days1", "Erinnerung, Tage nach Fälligkeit", 1)}${bill("dun_days2", "1. Mahnung, Tage nach Fälligkeit", 1)}${bill("dun_fee2", "Gebühr 1. Mahnung (€)", 0.01)}${bill("dun_days3", "2. Mahnung, Tage nach Fälligkeit", 1)}${bill("dun_fee3", "Gebühr 2. Mahnung (€)", 0.01)}${bill("dun_interest", "Verzugszinsen (% im Jahr)", 0.01)}</div>
    <button class="btn primary" type="button" id="saveBilling">Speichern</button>
    <p class="note">0 bedeutet: keine Gebühr, keine Zinsen. Zwischen zwei Stufen liegen mindestens 7 Tage. Ein eigenes Zahlungsziel trägst du beim Kunden ein.</p></div></div>`;
}
const svcRow = (s, i) => `<div class="svc-row" data-row="${i}" data-id="${esc(s.id || "")}"><input data-k="name" value="${esc(s.name)}" aria-label="Leistung"><input data-k="price" type="number" min="0" step="0.01" value="${esc(s.price)}" aria-label="Preis"><input data-k="unit" value="${esc(s.unit)}" aria-label="Einheit"></div>`;
function readSvcRows() {
  return [...document.querySelectorAll("#svcList .svc-row")].map(r => ({ id: r.dataset.id || null, name: r.querySelector('[data-k="name"]').value, price: +r.querySelector('[data-k="price"]').value || 0, unit: r.querySelector('[data-k="unit"]').value }));
}
function companyPayload() {
  const v = id => $("#s-" + id).value;
  return { name: v("name"), street: v("street"), zip: v("zip"), city: v("city"), email: v("email"), phone: v("phone"), tax_no: v("tax_no"), vat_id: v("vat_id"), iban: v("iban"), bank: v("bank"), vat_rate: +v("vat_rate"), small_business: $("#s-small").checked, website_hero: v("website_hero"), review_url: v("review_url"), preset: v("preset") };
}

/* ---------- Mein Zugang ---------- */
/* ---------- Kundenportal (Verwaltung) ---------- */
let PORTAL = null;
async function loadPortal() { PORTAL = await api("GET", "/api/portal"); render(); }
async function portalSwitch(on) {
  try { await api("PUT", "/api/portal", { enabled: on }); closeModal(); toast(on ? "Kundenportal eingeschaltet." : "Kundenportal ausgeschaltet."); await loadPortal(); } catch (e) { toast(e.message); }
}
function vPortal() {
  if (!PORTAL) { loadPortal().catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  const p = PORTAL;
  return `<div class="card"><div class="toolbar" style="margin:0"><div style="flex:1;min-width:220px"><h2>Das Portal ist ${p.enabled ? "eingeschaltet" : "ausgeschaltet"}</h2><p class="hint" style="margin:0">${p.enabled ? "Kunden mit Zugang können sich unter dieser Adresse anmelden." : "Von außen ist nichts erreichbar. Zugänge kannst du schon vorbereiten."}</p></div>
    ${p.enabled ? `<button class="btn" type="button" id="portalOff">Ausschalten</button>` : `<button class="btn primary" type="button" id="portalOn">Einschalten</button>`}</div>
    ${p.enabled ? `<div class="copyline" style="margin-top:14px"><input id="portalUrl" readonly value="${esc(location.origin + p.path)}" aria-label="Adresse des Kundenportals"><button class="btn" type="button" data-copy="portalUrl">Kopieren</button><a class="btn" href="${esc(p.path)}" target="_blank" rel="noopener">Öffnen</a></div>` : ""}</div>
  <div class="card"><div class="toolbar"><div style="flex:1;min-width:220px"><h2>Zugänge der Kunden</h2><p class="hint" style="margin:0">Jeder Zugang gehört zu genau einem Kunden und zeigt nur dessen Lieferungen</p></div><button class="btn${p.enabled ? " primary" : ""}" type="button" id="addPortal">+ Zugang anlegen</button></div>
  ${p.users.length ? `<div class="tbl-wrap"><table><thead><tr><th>Kunde</th><th>Person</th><th>Zuletzt angemeldet</th><th></th></tr></thead><tbody>
  ${p.users.map(u => `<tr><td><b style="font-weight:500">${esc(u.customer)}</b><br><span class="muted">${esc(u.customer_no)}</span></td><td>${esc(u.name)}<br><span class="muted">${esc(u.email)}</span></td><td class="muted num">${u.last_login_at ? `${fmtD(u.last_login_at)} ${fmtT(u.last_login_at)}` : "noch nie"}</td>
  <td class="r"><div class="row-actions"><button class="btn small" type="button" data-portalreset="${u.id}">Neues Passwort</button><button class="btn small danger" type="button" data-portalremove="${u.id}">Entfernen</button></div></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Noch kein Kunde hat einen Zugang.</div>`}
  <p class="note">Kunden sehen Bestellung, Ware, Status, Lieferschein und gemeldete Abweichungen. Preise, Bestand, Lagerplätze, interne Notizen und andere Kunden sehen sie nicht.</p></div>`;
}
function portalUserDialog() {
  const cs = S.customers.filter(c => !c.anonymized).sort((a, b) => a.name.localeCompare(b.name, "de"));
  if (!cs.length) return toast("Lege zuerst einen Kunden an.");
  modal(`<header><div><h2>Zugang zum Kundenportal</h2><div class="muted" style="font-size:12.5px">Es wird keine E-Mail verschickt. Du gibst die Zugangsdaten selbst weiter.</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="p-err" hidden></p><label class="fld">Kunde<select id="p-cust">${cs.map(c => `<option value="${c.id}">${esc(c.name)} (${esc(c.no)})</option>`).join("")}</select></label>
  <label class="fld">Name der Person<input id="p-name" autocomplete="off"></label><label class="fld">E-Mail (zum Anmelden)<input id="p-email" type="email" autocomplete="off"></label></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="p-save">Anlegen</button></footer>`);
  const fill = () => { const c = cust($("#p-cust").value); $("#p-name").value = c.contact || ""; $("#p-email").value = c.email || ""; };
  $("#p-cust").addEventListener("change", fill); fill();
  $("#p-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try {
      const r = await api("POST", "/api/portal/users", { customerId: $("#p-cust").value, name: $("#p-name").value, email: $("#p-email").value });
      await loadPortal();
      credentialsModal("Zugang angelegt", r.email, r.tempPassword, PORTAL.enabled ? "" : `<p class="note">Das Portal ist noch ausgeschaltet. Der Zugang funktioniert erst, wenn du es einschaltest.</p>`, location.origin + PORTAL.path);
    } catch (e) { showErr("#p-err", e.message); ev.target.disabled = false; }
  });
}

function vKonto() {
  const u = ME.user;
  return `<div class="grid c11"><div class="card"><h2>Angemeldet als</h2><p class="hint">${esc(u.email)}</p>
    <label class="fld">Name<input id="k-name" value="${esc(u.name)}"></label><button class="btn" type="button" id="saveName">Name speichern</button>
    <h2 style="margin-top:22px">Passwort ändern</h2><p class="hint">Mindestens 10 Zeichen, mit Buchstaben und Ziffern</p><p class="err" id="k-err" hidden></p>
    <label class="fld">Aktuelles Passwort<input id="k-cur" type="password" autocomplete="current-password"></label>
    <label class="fld">Neues Passwort<input id="k-new" type="password" autocomplete="new-password"></label>
    <label class="fld">Neues Passwort wiederholen<input id="k-new2" type="password" autocomplete="new-password"></label>
    <button class="btn primary" type="button" id="savePw">Passwort ändern</button></div>
  <div class="card"><h2>Zwei-Faktor-Anmeldung</h2><p class="hint">Zusätzlich zum Passwort ein Code aus einer App wie Google Authenticator oder Microsoft Authenticator</p>
    ${u.totp ? `<div class="done-banner"><div><b>Eingeschaltet</b><div class="muted">Bei jeder Anmeldung wird ein Code abgefragt.</div></div></div>
      <label class="fld" style="margin-top:14px">Zum Ausschalten Passwort eingeben<input id="k-off" type="password" autocomplete="current-password"></label><button class="btn danger" type="button" id="totpOff">Zwei-Faktor ausschalten</button>`
      : `<div id="totpBox"><button class="btn primary" type="button" id="totpStart">Einrichten</button></div>`}
    <h2 style="margin-top:22px">Abmelden</h2><p class="hint">Beendet die Sitzung auf diesem Gerät</p><button class="btn" type="button" data-logout>Abmelden</button></div></div>`;
}

/* ---------- Administration ---------- */
let ADMIN = null, BACKUP = {};
let DLINK = null; // Demo-Link für Interessenten
async function loadAdmin() {
  const [a, d, b] = await Promise.all([api("GET", "/api/admin/companies"), api("GET", "/api/admin/demo-link"), api("GET", "/api/admin/backup")]);
  ADMIN = a.companies; DLINK = d.link; BACKUP = b.backup; render();
}
function demoLinkCard() {
  const l = DLINK;
  return `<div class="card"><h2>Demo-Link für Interessenten</h2><p class="hint">Wer den Link öffnet, klickt ohne Passwort durch eine eigene Musterfirma mit erfundenen Daten. Echte Firmen sind darüber nicht erreichbar.</p>
  ${l ? `<div class="copyline" style="flex-wrap:wrap"><input id="demoUrl" readonly value="${esc(location.origin + l.path)}" aria-label="Demo-Link" style="min-width:220px"><button class="btn primary" type="button" data-copy="demoUrl">Link kopieren</button><button class="btn danger" type="button" data-demolink="off">Ausschalten</button></div>
  <p class="note">Gültig bis ${fmtD(l.expires_at)}. ${l.visits ? `${l.visits}-mal gestartet, zuletzt am ${lgWhen(l.last_visit)}.` : "Noch nicht gestartet."} Beim Ausschalten enden alle laufenden Demos und ihre Daten werden gelöscht.</p>`
    : `<button class="btn primary" type="button" data-demolink="on">Demo-Link einschalten</button><p class="note">Zurzeit ausgeschaltet. Nach dem Einschalten gilt der Link 30 Tage.</p>`}</div>`;
}
function backupCard() {
  const when = b => b?.last_ok ? `zuletzt erfolgreich am ${fmtD(b.last_ok)} um ${fmtT(b.last_ok)} Uhr` : "noch nie erfolgreich";
  const row = (kind, name, none) => {
    const b = BACKUP[kind], [cls, txt] = !b ? ["warn", none] : !b.ok ? ["crit", "Fehler"] : b.overdue ? ["crit", "Überfällig"] : ["green", "In Ordnung"];
    return `<tr><td><b style="font-weight:500">${name}</b><br><span class="pill ${cls}">${txt}</span></td><td class="muted">${b ? esc(when(b)) : ""}${b?.info ? `<br>${esc(b.info)}` : ""}</td></tr>`;
  };
  return `<div class="card"><h2>Datensicherung</h2><p class="hint">Läuft jede Nacht um 2 Uhr von selbst</p><div class="tbl-wrap"><table><tbody>
  ${row("lokal", "Auf diesem Server", "Noch kein Lauf")}${row("extern", "Außerhalb des Servers", "Nicht eingerichtet")}${row("probe", "Probe-Wiederherstellung", "Noch kein Lauf")}</tbody></table></div></div>`;
}
function vAdmin() {
  if (!ADMIN) { loadAdmin().catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  return demoLinkCard() + adminTable();
}
function adminTable() {
  return `<div class="card"><div class="toolbar"><div><h2>Firmen</h2><p class="hint" style="margin:0">Jede Firma hat eigene Daten und eigene Zugänge</p></div><div style="flex:1"></div><button class="btn" type="button" id="musterlauf">Musterlauf Oliven anlegen</button><button class="btn primary" type="button" id="addCompany">+ Firma mit Inhaber anlegen</button></div>
  <div class="tbl-wrap"><table><thead><tr><th>Firma</th><th>Ort</th><th>Inhaber</th><th class="r">Zugänge</th><th class="r">Kunden</th><th>Angelegt</th><th></th></tr></thead><tbody>
  ${ADMIN.map(c => `<tr><td><b style="font-weight:500">${esc(c.name)}</b>${c.is_demo ? ` <span class="pill warn">Beispiel</span>` : ""}</td><td>${esc(c.city)}</td><td class="muted">${esc(c.owners || "–")}</td><td class="r num">${c.users}</td><td class="r num">${c.customers}</td><td class="num muted">${fmtD(c.created_at)}</td>
  <td class="r"><div class="row-actions">${c.is_demo ? "" : `<button class="btn small" type="button" data-kilive="${c.id}">${c.ai_live_ok_at ? "KI-Freigabe zurücknehmen" : "KI freigeben"}</button>`}<button class="btn small" type="button" data-open-co="${c.id}">Öffnen</button><button class="btn small danger" type="button" data-del-co="${c.id}">Löschen</button></div></td></tr>`).join("") || `<tr><td colspan="7" class="muted">Noch keine Firmen.</td></tr>`}
  </tbody></table></div><p class="note">Als Administrator kannst du jede Firma öffnen, zum Beispiel um bei der Einrichtung zu helfen. Das steht dann im Änderungsprotokoll der Firma.</p></div>${backupCard()}`;
}
function addCompanyDialog(presets) {
  modal(`<header><div><h2>Firma mit Inhaber anlegen</h2><div class="muted" style="font-size:12.5px">Der Inhaber bekommt ein Startpasswort und richtet den Rest selbst ein</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="c-err" hidden></p><div class="form-grid">
  <label class="fld full">Firmenname<input id="c-name" autocomplete="off"></label><label class="fld">Ort<input id="c-city" autocomplete="off"></label>
  <label class="fld">Branche<select id="c-preset">${Object.entries(presets).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("")}</select></label>
  <label class="fld">Name des Inhabers<input id="c-oname" autocomplete="off"></label><label class="fld">E-Mail des Inhabers<input id="c-oemail" type="email" autocomplete="off"></label></div></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="c-save">Anlegen</button></footer>`);
  $("#c-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try {
      const email = $("#c-oemail").value.trim();
      const r = await api("POST", "/api/admin/companies", { name: $("#c-name").value, city: $("#c-city").value, preset: $("#c-preset").value, ownerName: $("#c-oname").value, ownerEmail: email });
      await refreshMe();
      if (!S) await switchCompany(r.companyId); else await loadAdmin();
      if (r.tempPassword) credentialsModal("Firma und Inhaber-Zugang angelegt", email, r.tempPassword, `<p class="note">Gib diese Daten dem Inhaber. Beim ersten Anmelden startet er die Einrichtung.</p>`);
      else { closeModal(); toast("Firma angelegt. Der Inhaber hatte schon einen Zugang und sieht die Firma jetzt in seiner Auswahl."); }
    } catch (e) { showErr("#c-err", e.message); ev.target.disabled = false; }
  });
}

/* ---------- Lager & Versand ---------- */
let LG = null;              // Lagerdaten der Firma
let MUSTER_PENDING = null;  // nach dem Anlegen ohne geöffnete Firma: beim Schließen öffnen
let lgSel = null;           // ausgewählter Kundenauftrag
let lgQ = "";
let expJump = false;        // aus dem Cockpit direkt zur Karte „Ablaufende Ware“ springen
async function loadLager() { await fetchLager(); render(); if (expJump) { expJump = false; $("#ablauf")?.scrollIntoView({ block: "start" }); } }
const lgArt = id => LG.articles.find(a => a.id === id);
const lgLoc = id => LG.locations.find(l => l.id === id);
const lgStaff = id => LG.staff.find(s => s.id === id);
const lgName = id => lgStaff(id)?.name || "–";
const lgStock = (artId, locId) => (LG.stock.find(s => s.article_id === artId && s.location_id === locId) || { qty_base: 0 }).qty_base;
const lgQty = (a, base) => !a ? String(base) : a.per_unit > 1
  ? `${base / a.per_unit} ${a.unit === "Karton" ? (base / a.per_unit === 1 ? "Karton" : "Kartons") : a.unit} = ${base} ${a.base_unit}` : `${base} ${a.base_unit}`;
const lgWhen = d => d ? `${fmtD(d)}, ${fmtT(d)} Uhr` : "";
const lgOrders = () => S.documents.filter(b => b.type === "Auftrag" && b.status !== "storniert" && wareOf(b).length);
const lgPickLines = p => p ? LG.pickLines.filter(l => l.pick_id === p.id) : [];
const lgBad = l => (l.damaged_units || 0) + (l.missing_units || 0);
const lgLot = l => `${l.batch ? ` · Charge ${esc(l.batch)}` : ""}${l.best_before ? ` · MHD ${fmtD(l.best_before)}` : ""}`;
function lgTrace(o) {
  const pick = LG.picks.find(p => p.order_id === o.id);
  const dn = pick && LG.deliveryNotes.find(d => d.pick_id === pick.id);
  return { pick, dn, lines: lgPickLines(pick) };
}
// Bedarf je Artikel in Basiseinheiten (mehrere Positionen desselben Artikels zusammen)
function lgNeed(o) {
  const m = new Map();
  wareOf(o).forEach(l => m.set(l.article_id, (m.get(l.article_id) || 0) + (+l.qty) * (lgArt(l.article_id)?.per_unit || 1)));
  return [...m].map(([id, base]) => ({ a: lgArt(id), base }));
}
// Freie Chargen eines Artikels auf Lagerplätzen, kürzestes MHD zuerst, ohne abgelaufene und reservierte Ware
function lgLots(artId, locId) {
  return LG.stockBatches.filter(b => b.article_id === artId && !b.expired && b.free_base > 0 && (locId ? b.location_id === locId : lgLoc(b.location_id)?.kind === "lager"));
}
const lgFree = artId => lgLots(artId).reduce((x, b) => x + b.free_base, 0);
const lgShort = o => lgNeed(o).filter(n => lgFree(n.a?.id) < n.base);
function lgWare(o) {
  const w = wareOf(o), a = lgArt(w[0].article_id);
  return `${units(a?.unit || w[0].unit, w[0].qty)} ${a?.sku || w[0].service}${w.length > 1 ? ` und ${w.length - 1} weitere` : ""}`;
}
function lgStatus(o) {
  const { pick, dn } = lgTrace(o);
  if (dn?.deviation === "offen") return ["Abweichung offen", "crit"];
  if (dn?.delivered_at) return [dn.deviation === "geklaert" ? "zugestellt, geklärt" : "zugestellt", "green"];
  if (dn?.handed_at) return ["unterwegs", "green"];
  if (dn) return ["Lieferschein erstellt", "warn"];
  if (pick?.status === "gepackt") return ["gepackt, am Versandtor", "warn"];
  if (pick) return ["reserviert", "blue"];
  return ["Bestellung erfasst", ""];
}
function lgAnswer(o) {
  const { pick, dn, lines } = lgTrace(o), w = wareOf(o), a = lgArt(w[0].article_id);
  const same = w.every(l => l.unit === w[0].unit); // „40 Kartons“, bei gemischten Einheiten „3 Artikel“
  const q = same ? units(a?.unit || w[0].unit, w.reduce((n, l) => n + +l.qty, 0)) : `${w.length} Artikel`;
  if (dn?.delivered_at) {
    const bad = lines.reduce((x, l) => x + lgBad(l), 0);
    return `Ja, zugestellt: ${dn.received_by} hat die Ware am ${lgWhen(dn.delivered_at)} angenommen. Beleg: Lieferschein ${dn.no}.${bad ? ` ${bad} von ${dn.qty_units} Packstücken waren beschädigt oder fehlten${dn.deviation === "offen" ? ", das klären wir gerade" : ". Berechnet wird nur die angenommene Ware"}.` : ""}`;
  }
  if (dn?.handed_at) return `Ja, Ihre ${q} sind unterwegs. ${dn.driver}${dn.carrier ? ` (${dn.carrier})` : ""} hat sie am ${lgWhen(dn.handed_at)} mit Lieferschein ${dn.no} übernommen, Tour ${dn.tour}.`;
  if (dn) return `Noch nicht unterwegs: Die Ware ist gepackt und Lieferschein ${dn.no} liegt bereit. Die Abholung steht noch aus.`;
  if (pick?.status === "gepackt") return `Noch nicht unterwegs: ${lgName(pick.picker_id)} hat die Ware gepackt, sie steht auf ${lgLoc(pick.to_loc)?.code}. Der Lieferschein fehlt noch.`;
  if (pick) return `Noch nicht unterwegs: Ihre ${q} sind im Lager reserviert und werden als Nächstes gepackt.`;
  const short = lgShort(o);
  return `Ihre Bestellung ${o.customer_ref || o.no} ist erfasst. ${!short.length ? "Die Ware ist im Lager und wird als Nächstes für Sie reserviert." : w.length > 1 && short.length < lgNeed(o).length ? `Es fehlt noch: ${short.map(n => n.a?.name).join(", ")}.` : "Die Ware ist noch nicht im Lager, der Wareneingang steht aus."}`;
}

function vLager() {
  if (!LG) { loadLager().catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  if (!LG.articles.length) return `${banner()}<div class="card"><h2>Lager einrichten</h2><p class="hint">Drei Dinge, dann läuft jeder Auftrag mit Ware durch Wareneingang, Entnahme, Lieferschein und Übergabe</p>
    <div class="row-actions" style="justify-content:flex-start"><button class="btn primary" type="button" data-lg="art">+ Artikel</button><button class="btn" type="button" data-lg="loc">+ Lagerplatz</button><button class="btn" type="button" data-lg="staff">+ Person im Lager-Team</button></div></div>`;
  const q = lgQ.toLowerCase();
  const orders = lgOrders().filter(o => {
    if (!q) return true;
    const { pick, dn } = lgTrace(o);
    return [o.no, o.customer_ref, custName(o.customer_id), ...linesOf(o).map(l => l.service), pick?.no, dn?.no, dn?.tour, dn?.driver].join(" ").toLowerCase().includes(q);
  });
  if (lgSel && !S.documents.some(d => d.id === lgSel)) lgSel = null;
  const sel = lgSel ? S.documents.find(d => d.id === lgSel) : (q && orders.length === 1 ? orders[0] : null);
  return `${banner()}
  <div class="card"><div class="toolbar"><input type="search" id="lq" placeholder="Auftrag, Bestellnummer, Kunde, Lieferschein, Tour oder Fahrer" value="${esc(lgQ)}" aria-label="Kundenauftrag suchen" style="flex:1;min-width:220px">
  <button class="btn primary" type="button" data-new="auftrag">+ Auftrag</button><button class="btn" type="button" data-new="import">Aufträge einlesen</button><a class="btn" href="/api/lager/delivery-notes.csv" download>Geprüfte Mengen (CSV)</a></div>
  ${sel ? lgTraceCard(sel) : ""}
  <div class="tbl-wrap"><table><thead><tr><th>Auftrag</th><th>Kunde</th><th>Ware</th><th>Datum</th><th>Versand</th></tr></thead><tbody>
  ${orders.map(o => { const [t, c] = lgStatus(o); return `<tr class="click${sel && sel.id === o.id ? " sel" : ""}" data-lgo="${o.id}" tabindex="0"><td class="num"><b style="font-weight:500">${esc(o.no)}</b>${o.customer_ref ? `<br><span class="muted">Best. ${esc(o.customer_ref)}</span>` : ""}</td><td>${esc(custName(o.customer_id))}</td><td class="muted">${esc(lgWare(o))}</td><td class="num muted">${fmtD(o.date)}</td><td><span class="pill ${c}">${esc(t)}</span></td></tr>`; }).join("")
    || `<tr><td colspan="5" class="muted">${lgOrders().length ? "Keine Treffer." : "Noch kein Auftrag mit Lagerware. Lege oben einen Auftrag an oder lies Aufträge aus dem Warenwirtschaftsprogramm ein."}</td></tr>`}
  </tbody></table></div></div>
  ${S.reorders.length ? `<div class="card"><h2>Bestellvorschläge</h2><p class="hint">Diese Artikel haben ihren Meldebestand erreicht. Bestellt wird erst nach deiner Freigabe.</p><div class="decide">${S.reorders.map(reorderItem).join("")}</div></div>` : ""}
  ${lgExpiryCard()}
  ${lgStockCard()}
  ${lgBatchCard()}
  ${lgRecallCard()}
  <div class="grid c11">${lgInboundCard()}${lgMasterCard()}</div>
  ${lgMovesCard()}`;
}

// Zeilen einer Entnahme als kurze Liste: Artikel, Menge, Platz, Charge, MHD
const lgLineList = (lines, extra) => `<ul class="lots">${lines.map(l => { const a = lgArt(l.article_id); return `<li><b>${esc(a?.sku)}</b> ${esc(lgQty(a, l.qty_base))} · von ${esc(lgLoc(l.from_loc)?.code || "–")}${lgLot(l)}${extra ? extra(l) : ""}</li>`; }).join("")}</ul>`;
function lgTraceCard(o) {
  const cu = cust(o.customer_id), { pick, dn, lines } = lgTrace(o), need = lgNeed(o), multi = need.length > 1;
  const st = (done, cur, n, title, who, body, act) => `<li class="${done ? "done" : cur ? "cur" : ""}"${cur && !done ? ' aria-current="step"' : ""}><span class="s">${done ? "✓" : n}</span><div class="grow"><b>${title}</b>${who ? `<span class="who">${who}</span>` : ""}${body ? `<div class="d">${body}</div>` : ""}</div>${act ? `<div class="row-actions">${act}</div>` : ""}</li>`;
  const link = (href, t) => `<a class="btn small" href="${href}" target="_blank" rel="noopener">${t}</a>`;
  const addr = [cu?.street, [cu?.zip, cu?.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const short = pick ? [] : lgShort(o);
  const inv = S.documents.find(b => b.type === "Rechnung" && b.from_no === o.no && b.status !== "storniert");
  const done = [true, !short.length, !short.length, !!pick, !!pick && pick.status !== "offen", !!dn, !!dn?.handed_at, !!dn?.delivered_at && dn.deviation !== "offen", o.status === "erledigt"];
  const next = done.indexOf(false), cur = i => i === next;
  // Eingänge zu den Artikeln dieses Auftrags, nach der Zuteilung nur die wirklich verwendeten Chargen
  const recs = LG.receipts.filter(r => pick ? lines.some(l => l.article_id === r.article_id && l.batch === r.batch) : need.some(n => n.a?.id === r.article_id));
  const pos = LG.purchaseOrders.filter(p => p.status === "offen" && short.some(n => n.a?.id === p.article_id));
  const need1 = need.map(n => `${lgQty(n.a, n.base)} ${n.a?.sku || ""}`);
  const bad = lines.filter(lgBad), badN = bad.reduce((x, l) => x + lgBad(l), 0), why = finishBlock(o);
  return `<div class="trace">
  <div class="trace-head"><div><div class="muted" style="font-size:12.5px">Kundenauftrag${o.customer_ref ? ` · Bestellnummer des Kunden: ${esc(o.customer_ref)}` : ""}</div><h2 class="num">${esc(o.no)} · ${esc(cu?.name || "")}</h2>
    <div class="muted">${multi ? `${need.length} Artikel` : esc(need1[0])}${addr ? ` · ${esc(addr)}` : ""}${o.ship_hint ? ` · <b>${esc(o.ship_hint)}</b>` : ""}</div></div>
    <div class="row-actions">${link(`/doc/${o.id}`, "Auftrag ansehen")}<button class="btn small" type="button" data-lgclose>Schließen</button></div></div>
  <div class="answer"><span>Antwort an den Kunden</span>${esc(lgAnswer(o))}</div>
  <ol class="stations">
  ${st(true, false, 1, "Bestellung eingegangen", `erfasst ${lgWhen(o.date)}${o.from_no ? ` aus Angebot ${esc(o.from_no)}` : ""}`, `<ul class="lots">${linesOf(o).map(l => { const a = lgArt(l.article_id); return `<li>${a ? `<b>${esc(a.sku)}</b> ${esc(a.name)} · ${esc(lgQty(a, (+l.qty) * a.per_unit))}` : `${esc(l.service)} · ${esc(units(l.unit, l.qty))}`}</li>`; }).join("")}</ul>`, "")}
  ${st(done[1], cur(1), 2, "Ware vom Lieferanten angenommen", done[1] ? "" : pos.length ? pos.map(p => `erwartet: ${esc(p.no)} bei ${esc(p.supplier)} über ${esc(units(lgArt(p.article_id)?.unit, p.qty_units))} ${esc(lgArt(p.article_id)?.sku)}`).join("<br>") : "keine offene Einkaufsbestellung",
    `${short.length ? `<div>Es fehlen noch: ${short.map(n => `<b>${esc(lgQty(n.a, n.base - lgFree(n.a?.id)))}</b> ${esc(n.a?.sku)}`).join(", ")}</div>` : ""}${recs.length ? `<ul class="lots">${recs.slice(0, 6).map(r => `<li>${esc(lgArt(r.article_id)?.sku)}: <a href="/lager/we/${r.id}" target="_blank" rel="noopener">${esc(r.no)}</a> · ${esc(lgName(r.staff_id))}, ${lgWhen(r.created_at)}${lgLot(r)}</li>`).join("")}</ul>` : ""}`,
    done[1] ? "" : pos.length ? pos.map(p => `<button class="btn small primary" type="button" data-lgrec="${p.id}">Wareneingang buchen${pos.length > 1 ? ` (${esc(lgArt(p.article_id)?.sku)})` : ""}</button>`).join("") : `<button class="btn small" type="button" data-lg="po">+ Einkaufsbestellung</button>`)}
  ${st(done[2], false, 3, "Eingelagert", "", done[2] && !pick ? `Frei im Lager: ${need.map(n => `<b>${esc(lgQty(n.a, lgFree(n.a.id)))}</b> ${esc(n.a.sku)}`).join(", ")}` : pick ? `Lagerplätze: ${esc([...new Set(lines.map(l => l.from_code))].join(", "))}` : "", "")}
  ${st(done[3], cur(3), 4, "Ware für diesen Auftrag zugeteilt", pick ? `Entnahmeauftrag ${esc(pick.no)} · ${lgWhen(pick.created_at)} · nach ${esc(lgLoc(pick.to_loc)?.code)}` : "", pick ? lgLineList(lines) : "",
    pick ? link(`/lager/pl/${pick.id}`, "Entnahmeauftrag") : done[1] ? `<button class="btn small primary" type="button" data-lgalloc="${o.id}">Ware zuteilen</button>` : "")}
  ${st(done[4], cur(4), 5, "Entnommen, geprüft und gepackt", done[4] ? `${esc(lgName(pick.picker_id))} · ${lgWhen(pick.picked_at)}` : "", done[4] ? `${pick.qty_units} Versandstücke ${done[6] ? "standen" : "stehen"} auf <b>${esc(lgLoc(pick.to_loc)?.code)}</b> bereit` : "",
    pick && !done[4] ? `<button class="btn small primary" type="button" data-lgpick="${pick.id}">Entnahme bestätigen</button><button class="btn small" type="button" data-lgre="${o.id}">Neu zuteilen</button>` : "")}
  ${st(done[5], cur(5), 6, "Lieferschein erstellt", dn ? `${esc(lgName(dn.staff_id))} · ${lgWhen(dn.created_at)}` : "", dn ? `Lieferschein <b>${esc(dn.no)}</b> · ${dn.packages} Packstücke${dn.ship_hint ? ` · ${esc(dn.ship_hint)}` : ""}` : "",
    dn ? link(`/lager/ls/${dn.id}`, "Lieferschein öffnen") : done[4] ? `<button class="btn small primary" type="button" data-lgdn="${pick.id}">Lieferschein erstellen</button>` : "")}
  ${st(done[6], cur(6), 7, "An den Fahrer übergeben", done[6] ? `${esc(lgName(dn.handed_by))} an ${esc(dn.driver)}${dn.carrier ? ` · ${esc(dn.carrier)}` : ""} · ${lgWhen(dn.handed_at)}` : "", done[6] ? `Tour <b>${esc(dn.tour)}</b> · ${dn.packages} Packstücke mit ${esc(dn.no)}` : "",
    done[6] ? link(`/lager/wa/${dn.id}`, "Abholnachweis") : dn ? `<button class="btn small primary" type="button" data-lgho="${dn.id}">An Fahrer übergeben</button>` : "")}
  ${st(done[7], cur(7), 8, "Beim Kunden zugestellt", dn?.delivered_at ? `angenommen von ${esc(dn.received_by)} · ${lgWhen(dn.delivered_at)}` : done[6] ? "Gilt erst mit Empfangsbestätigung" : "",
    dn?.delivered_at ? `<b>${dn.qty_units - badN} von ${dn.qty_units}</b> Packstücken angenommen${bad.length ? `<ul class="lots">${bad.map(l => `<li class="bad"><b>${esc(lgArt(l.article_id)?.sku)}</b>${lgLot(l)}: ${[l.damaged_units ? `${l.damaged_units} Bruch` : "", l.missing_units ? `${l.missing_units} fehlt` : ""].filter(Boolean).join(", ")}</li>`).join("")}</ul>` : ""}${dn.deviation_note ? `<div style="white-space:pre-line">${esc(dn.deviation_note)}</div>` : ""}${dn.deviation === "geklaert" ? `<div>Abweichung geklärt am ${lgWhen(dn.cleared_at)}${dn.cleared_by_name ? ` von ${esc(dn.cleared_by_name)}` : ""}</div>` : ""}` : "",
    dn?.deviation === "offen" ? `<button class="btn small primary" type="button" data-lgclear="${dn.id}">Abweichung klären</button>` : done[6] && !dn.delivered_at ? `<button class="btn small primary" type="button" data-lgdel="${dn.id}">Zustellung bestätigen</button>` : "")}
  ${st(done[8], cur(8), 9, "Erledigt und abgerechnet", inv ? `Rechnung ${esc(inv.no)} über ${eur2(inv.gross)}` : done[8] ? "ohne Rechnung abgeschlossen" : why ? esc(why) : "Berechnet wird nur die angenommene Ware", "",
    inv ? link(`/doc/${inv.id}`, "Rechnung ansehen") : !done[8] && !why && o.status === "in Arbeit" ? `<button class="btn small primary" type="button" data-act="finish" data-id="${o.id}">Erledigt, Rechnung erstellen</button>` : "")}
  </ol></div>`;
}

function lgRuleCell(id) {
  const x = stockOf(id);
  if (!x) return "";
  return `<button class="btn small" type="button" data-rule="${id}" aria-label="Nachbestellung für ${esc(x.sku)} einstellen">${x.reorder_at === null ? "Einstellen" : esc(units(x.unit, x.reorder_at))}</button>${paused(x) && stockLevel(x)[0] < 3 ? `<br><span class="muted" style="font-size:12px">Pause bis ${fmtDs(x.paused_until)}</span>` : ""}`;
}
function lgStockCard() {
  const rows = LG.articles.map(a => {
    const per = LG.locations.map(l => [l, lgStock(a.id, l.id)]).filter(([, n]) => n);
    const total = per.reduce((x, [, n]) => x + n, 0), res = LG.reserved.find(r => r.article_id === a.id)?.qty_base || 0;
    const mine = LG.stockBatches.filter(b => b.article_id === a.id), old = mine.filter(b => b.expired).reduce((x, b) => x + b.free_base, 0);
    const free = mine.filter(b => !b.expired).reduce((x, b) => x + b.free_base, 0);
    return `<tr><td style="white-space:nowrap"><b style="font-weight:500">${esc(a.sku)}</b><br><span class="muted">${esc(a.name)}</span></td><td>${per.map(([l, n]) => `<div class="num">${esc(l.code)}: ${esc(lgQty(a, n))}</div>`).join("") || `<span class="muted">–</span>`}</td>
      <td class="r num">${esc(lgQty(a, total))}</td><td class="r num">${esc(lgQty(a, res))}</td><td class="r num"><b>${esc(lgQty(a, free))}</b>${old ? `<br><span class="pill crit">${esc(lgQty(a, old))} abgelaufen</span>` : ""}</td><td class="r">${lgRuleCell(a.id)}</td></tr>`;
  }).join("");
  return `<div class="card"><h2>Bestand</h2><p class="hint">Physisch im Haus, für Kunden reserviert und frei verfügbar</p>
  <div class="tbl-wrap"><table><thead><tr><th>Artikel</th><th>Plätze</th><th class="r">Im Haus</th><th class="r">Reserviert</th><th class="r">Frei</th><th class="r">Nachbestellen ab</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
function lgBatchCard() {
  const rows = LG.stockBatches.map(b => ({ ...b, a: lgArt(b.article_id), l: lgLoc(b.location_id) }))
    .sort((x, y) => (x.a?.sku || "").localeCompare(y.a?.sku || "") || (x.best_before ? +D(x.best_before) : Infinity) - (y.best_before ? +D(y.best_before) : Infinity) || (x.l?.code || "").localeCompare(y.l?.code || ""));
  const age = ({ expired, best_before: bb, a }) => expired ? ` <span class="pill crit">abgelaufen</span>` : bb && D(bb) - now() < (a?.warn_days ?? WARN_DAYS) * DAY ? ` <span class="pill warn">läuft bald ab</span>` : "";
  return `<div class="card"><h2>Bestand nach Charge</h2><p class="hint">Kürzestes Mindesthaltbarkeitsdatum zuerst, in dieser Reihenfolge wird zugeteilt. Abgelaufene Ware wird nie zugeteilt.</p>
  <div class="tbl-wrap"><table><thead><tr><th>Artikel</th><th>Charge</th><th>MHD</th><th>Platz</th><th class="r">Menge</th><th><span class="sr">Rückruf</span></th></tr></thead><tbody>
  ${rows.map(b => `<tr><td><b style="font-weight:500">${esc(b.a?.sku)}</b></td><td>${esc(b.batch || "–")}</td><td class="num">${b.best_before ? fmtD(b.best_before) + age(b) : "–"}</td><td>${esc(b.l?.code)}</td><td class="r num">${esc(lgQty(b.a, b.qty_base))}</td><td class="r">${b.batch ? `<button class="btn small" type="button" data-recall="${esc(b.batch)}" aria-label="Charge ${esc(b.batch)} verfolgen">Verfolgen</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">Noch kein Bestand.</td></tr>`}
  </tbody></table></div></div>`;
}
/* Rückruf: Wer hat diese Charge bekommen? Das Ergebnis wird mit jedem Laden des Lagers erneuert, nie veraltet gezeigt. */
let RC = { q: "", data: null, err: "", at: null };
async function fetchLager() {
  const [lg] = await Promise.all([api("GET", "/api/lager"), RC.data ? loadRecall() : null]);
  LG = lg;
}
async function loadRecall() {
  try { RC = { ...RC, data: await api("GET", `/api/lager/batches/${encodeURIComponent(RC.q)}`), err: "", at: now() }; } catch (e) { RC = { ...RC, data: null, err: e.message }; }
}
async function recall(batch) {
  RC = { q: batch.trim(), data: null, err: "", at: null };
  if (!RC.q) RC.err = "Bitte eine Charge eingeben.";
  else await loadRecall();
  render(); $("#recall")?.scrollIntoView({ block: "start" });
}
function lgRecallCard() {
  const known = [...new Set(LG.receipts.map(r => r.batch).filter(Boolean))].sort(), d = RC.data;
  const u = encodeURIComponent(d?.batch || "");
  const tbl = (title, head, rows, empty) => `<h3 class="sec">${title}</h3><div class="tbl-wrap"><table><thead><tr>${head.map(h => `<th${h[0] === ">" ? ' class="r"' : ""}>${h.replace(">", "")}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${head.length}" class="muted">${empty}</td></tr>`}</tbody></table></div>`;
  return `<div class="card" id="recall"><h2>Rückruf: Wer hat diese Charge bekommen?</h2><p class="hint">Zeigt Lieferant, alle belieferten Kunden und den Rest im Lager</p>
  <form class="toolbar" id="rcForm"><label class="sr" for="rcq">Charge</label><input type="search" id="rcq" list="rcList" placeholder="Charge, z. B. ${esc(known[0] || "OL-D01")}" value="${esc(RC.q)}" autocomplete="off"><datalist id="rcList">${known.map(b => `<option value="${esc(b)}">`).join("")}</datalist><button class="btn primary" type="submit">Suchen</button>
  ${d ? `<a class="btn" href="/lager/charge/${u}" target="_blank" rel="noopener">Drucken</a><a class="btn" href="/api/lager/batches/${u}?format=csv" download>CSV</a>` : ""}</form>
  ${RC.err ? `<p class="err" role="alert">${esc(RC.err)}</p>` : ""}
  ${d ? `<div role="status"><p style="margin:0 0 6px"><b>Charge ${esc(d.batch)}:</b> Belieferte Kunden: ${new Set(d.shipped.map(x => x.customer_no)).size} · Ausgelieferte Einheiten: ${d.shipped.reduce((x, y) => x + y.units, 0)} · Noch im Haus: ${d.on_hand.reduce((x, y) => x + y.units, 0)} <span class="muted">· Stand ${fmtT(RC.at)}</span></p>${d.warning ? `<p class="err">${esc(d.warning)}</p>` : ""}</div>
  ${tbl("Ausgeliefert an", ["Kunde", "Auftrag", "Lieferschein", "Datum", ">Geliefert", ">Angenommen", ">Bruch", ">Fehlt"], d.shipped.map(x => `<tr><td><b style="font-weight:500">${esc(x.customer)}</b>${x.phone || x.email ? `<br><span class="muted">${esc([x.phone, x.email].filter(Boolean).join(" · "))}</span>` : ""}</td><td class="num">${esc(x.order_no)}</td><td class="num">${esc(x.dn_no)}</td><td class="num">${x.date ? fmtD(x.date) : "–"}</td><td class="r num">${esc(units(x.unit, x.units))}</td><td class="r num">${x.accepted === null ? "offen" : x.accepted}</td><td class="r num">${x.damaged}</td><td class="r num">${x.missing}</td></tr>`), "Diese Charge ging noch an keinen Kunden.")}
  ${tbl("Noch im Haus", ["Platz", "Artikel", ">Menge"], d.on_hand.map(x => `<tr><td>${esc(x.location)}</td><td>${esc(x.article)}</td><td class="r num">${esc(units(x.unit, x.units))}</td></tr>`), "Nichts mehr im Haus.")}
  ${d.written_off.length ? tbl("Ausgebucht", ["Beleg", "Datum", "Grund", "Person", ">Menge"], d.written_off.map(x => `<tr><td class="num">${esc(x.no)}</td><td class="num">${fmtD(x.date)}</td><td>${esc(x.reason)}</td><td>${esc(x.staff || "–")}</td><td class="r num">${esc(units(x.unit, x.units))}</td></tr>`), "") : ""}
  ${tbl("Eingegangen von", ["Lieferant", "Eingang", "Artikel", "Datum", "MHD", ">Menge"], d.received.map(x => `<tr><td>${esc(x.supplier)}</td><td class="num">${esc(x.no)}</td><td>${esc(x.article)}</td><td class="num">${fmtD(x.date)}</td><td class="num">${x.best_before ? fmtD(x.best_before) : "–"}</td><td class="r num">${esc(units(x.unit, x.qty))}</td></tr>`), "Kein Wareneingang zu dieser Charge.")}` : ""}
  </div>`;
}
function lgInboundCard() {
  return `<div class="card"><div class="toolbar"><div><h2>Einkauf und Wareneingang</h2><p class="hint" style="margin:0">Erwartete Lieferungen und gebuchte Eingänge</p></div><div style="flex:1"></div><button class="btn small" type="button" data-lg="po">+ Einkaufsbestellung</button></div>
  <div class="tbl-wrap"><table><thead><tr><th>Bestellung</th><th>Lieferant</th><th>Ware</th><th></th></tr></thead><tbody>
  ${LG.purchaseOrders.map(p => { const a = lgArt(p.article_id), r = LG.receipts.find(x => x.po_id === p.id); return `<tr><td class="num">${esc(p.no)}</td><td>${esc(p.supplier)}</td><td class="muted">${esc(lgQty(a, p.qty_units * (a?.per_unit || 1)).split(" = ")[0])} ${esc(a?.sku || "")}</td>
    <td class="r">${r ? `<a class="btn small" href="/lager/we/${r.id}" target="_blank" rel="noopener">${esc(r.no)}</a>` : p.status === "storniert" ? `<span class="pill crit">Storniert</span>` : `<div class="row-actions"><button class="btn small" type="button" data-potext="${p.id}">Bestelltext</button><button class="btn small danger" type="button" data-pocancel="${p.id}">Stornieren</button><button class="btn small primary" type="button" data-lgrec="${p.id}">Eingang buchen</button></div>`}</td></tr>`; }).join("") || `<tr><td colspan="4" class="muted">Keine Einkaufsbestellungen.</td></tr>`}
  </tbody></table></div></div>`;
}
function lgMovesCard() {
  const kind = { eingang: "Eingang", entnahme: "Umlagerung", ausgang: "Ausgang", ausbuchung: "Ausbuchung" };
  return `<div class="card"><h2>Bewegungen</h2><p class="hint">Jede Bestandsänderung mit Beleg, Person und Zeit</p>
  <div class="tbl-wrap"><table><thead><tr><th>Zeit</th><th>Art</th><th>Beleg</th><th>Ware</th><th>Von → Nach</th><th class="r">Menge</th><th>Person</th></tr></thead><tbody>
  ${LG.moves.slice(0, 12).map(m => `<tr><td class="num muted">${fmtDs(m.created_at)} ${fmtT(m.created_at)}</td><td>${kind[m.kind]}</td><td class="num">${esc(m.ref)}</td><td>${esc(lgArt(m.article_id)?.sku)}${m.batch ? `<br><span class="muted">${esc(m.batch)}</span>` : ""}</td><td>${esc(lgLoc(m.from_loc)?.code || "Lieferant")} → ${esc(lgLoc(m.to_loc)?.code || (m.kind === "ausbuchung" ? m.reason : "Kunde"))}</td><td class="r num">${esc(lgQty(lgArt(m.article_id), m.qty_base))}</td><td>${esc(lgName(m.staff_id))}</td></tr>`).join("") || `<tr><td colspan="7" class="muted">Noch keine Bewegungen.</td></tr>`}
  </tbody></table></div></div>`;
}
function lgMasterCard() {
  return `<div class="card"><div class="toolbar"><div><h2>Stammdaten</h2><p class="hint" style="margin:0">Artikel, Plätze und Lager-Team</p></div></div>
  <div class="row-actions" style="justify-content:flex-start;margin-bottom:10px"><button class="btn small" type="button" data-lg="art">+ Artikel</button><button class="btn small" type="button" data-lg="loc">+ Platz</button><button class="btn small" type="button" data-lg="staff">+ Person</button><button class="btn small" type="button" data-lg="vat">Steuersatz ändern</button></div>
  <p class="note" style="margin:0 0 4px"><b>Artikel:</b> ${LG.articles.map(a => `${esc(a.sku)} · ${esc(a.name)} (${esc(a.unit)} zu ${a.per_unit} ${esc(a.base_unit)}${a.track_batch ? ", Charge und MHD" : ""}, USt. ${+(a.vat_rate ?? S.company.vat_rate)} %)`).join("; ")}</p>
  <p class="note" style="margin:0 0 4px"><b>Plätze:</b> ${LG.locations.map(l => `${esc(l.code)} ${esc(l.name)}${l.kind === "versand" ? " (Versand)" : ""}`).join("; ") || "–"}</p>
  <p class="note" style="margin:0"><b>Lager-Team:</b> ${LG.staff.map(s => `${esc(s.name)}${s.role ? " · " + esc(s.role) : ""}`).join("; ") || "–"}</p></div>`;
}

/* Dialoge */
const isMuster = () => S.company.wh_style === "muster";
const staffOpts = role => LG.staff.map(s => `<option value="${s.id}" ${role && (s.role || "").toLowerCase().includes(role) ? "selected" : ""}>${esc(s.name)}${s.role ? " · " + esc(s.role) : ""}</option>`).join("");
const locOpts = (kind, selId) => LG.locations.filter(l => !kind || l.kind === kind).map(l => `<option value="${l.id}" ${l.id === selId ? "selected" : ""}>${esc(l.code)} · ${esc(l.name)}</option>`).join("");
function lgDialog(title, sub, fields, save, cta, wide, after) {
  modal(`<header><div><h2>${title}</h2><div class="muted" style="font-size:12.5px">${sub}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="lg-err" role="alert" hidden></p><div class="fgrid">${fields}</div></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="lg-save">${cta}</button></footer>`, wide);
  const v = id => { const e = $("#" + id); return e ? (e.type === "checkbox" ? e.checked : e.value) : undefined; };
  $("#lg-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try { const r = await save(v); closeModal(); toast(r.message || "Gespeichert."); await refresh(); after?.(r); }
    catch (e) { showErr("#lg-err", e.message); $("#lg-err")?.scrollIntoView({ block: "nearest" }); ev.target.disabled = false; }
  });
}
function lgNeedStaff() { if (!LG.staff.length) { toast("Lege zuerst unter Stammdaten eine Person im Lager-Team an."); return true; } return false; }
function lgReceiveDialog(po) {
  if (lgNeedStaff()) return;
  const a = lgArt(po.article_id), m = isMuster() && a.sku === "DEMO-OL-01"; // Vorbelegung nur für den Oliven-Ablauf
  lgDialog(`Wareneingang zu ${esc(po.no)}`, `${esc(po.supplier)} · bestellt ${po.qty_units} ${esc(a.unit)} ${esc(a.sku)}${a.per_unit > 1 ? ` zu je ${a.per_unit} ${esc(a.base_unit)}` : ""}`,
    `<label class="fld">Angenommen von<select id="w-staff">${staffOpts("eingang")}</select></label>
     <label class="fld">Beleg des Lieferanten<input id="w-doc" value="${m ? "DEMO-EL-01" : ""}" autocomplete="off"></label>
     <label class="fld">Gezählt (${esc(a.unit)}, unbeschädigt)<input id="w-qty" type="number" min="1" step="1" value="${po.qty_units}"></label>
     <label class="fld">Einlagern auf<select id="w-loc">${locOpts("lager")}</select></label>
     ${a.track_batch ? `<label class="fld">Charge<input id="w-batch" value="${m ? "OL-D01" : ""}" autocomplete="off"></label><label class="fld">Mindesthaltbarkeit<input id="w-bb" type="date" value="${m ? "2028-12-31" : ""}"></label>` : ""}
     <label class="fld full">Bemerkung<input id="w-note" autocomplete="off"></label>`,
    v => api("POST", `/api/lager/purchase-orders/${po.id}/receive`, { staff_id: v("w-staff"), supplier_doc: v("w-doc"), qty_units: +v("w-qty"), location_id: v("w-loc"), batch: v("w-batch"), best_before: v("w-bb"), note: v("w-note") }),
    "Eingang buchen");
}
// Vorschau der Zuteilung wie auf dem Server: kürzestes MHD zuerst, nur ganze Einheiten
function lgPlan(o, locId) {
  const used = new Map();
  return wareOf(o).map(l => {
    const a = lgArt(l.article_id), take = []; let rest = (+l.qty) * a.per_unit;
    for (const b of lgLots(a.id, locId)) {
      const k = [a.id, b.location_id, b.batch, b.best_before].join("|"), free = b.free_base - (used.get(k) || 0);
      const n = Math.min(rest, Math.floor(free / a.per_unit) * a.per_unit);
      if (n > 0) { take.push({ article_id: a.id, from_loc: b.location_id, batch: b.batch, best_before: b.best_before, qty_base: n }); used.set(k, (used.get(k) || 0) + n); rest -= n; }
      if (!rest) break;
    }
    return { a, l, take, rest };
  });
}
function lgAllocDialog(o) {
  lgDialog(`Ware für ${esc(o.no)} zuteilen`, esc(custName(o.customer_id)),
    `<label class="fld">Entnehmen von<select id="al-from"><option value="">Alle Lagerplätze, kürzestes MHD zuerst</option>${locOpts("lager")}</select></label>
     <label class="fld">Bereitstellen auf<select id="al-to">${locOpts("versand")}</select></label>
     <div class="full" id="al-plan" aria-live="polite"></div>`,
    v => api("POST", `/api/lager/orders/${o.id}/allocate`, { from_loc: v("al-from") || undefined, to_loc: v("al-to") }), "Zuteilen und reservieren");
  const draw = () => {
    $("#al-plan").innerHTML = lgPlan(o, $("#al-from").value).map(x => `<div class="plan"><b>${esc(x.a.sku)} · ${esc(x.a.name)}</b><span class="muted">gebraucht: ${esc(units(x.a.unit, x.l.qty))}</span>${lgLineList(x.take)}${x.rest ? `<p class="err" style="margin:0">Es fehlen ${esc(lgQty(x.a, x.rest))}.</p>` : ""}</div>`).join("");
  };
  $("#al-from").addEventListener("change", draw); draw();
}
function lgPickDialog(p) {
  if (lgNeedStaff()) return;
  const lines = lgPickLines(p);
  lgDialog(`Entnahme ${esc(p.no)} bestätigen`, `Bereitstellen auf ${esc(lgLoc(p.to_loc).code)}`,
    `<div class="full plan"><b>Diese Ware entnehmen</b>${lgLineList(lines)}</div>
     <label class="fld">Entnommen und gepackt von<select id="pk-staff">${staffOpts("kommission")}</select></label>
     <label class="fld">Entnommene Versandstücke gesamt<input id="pk-qty" type="number" min="1" step="1" inputmode="numeric" value=""></label>
     <p class="note full" style="margin:0">Zur Kontrolle die gezählte Gesamtmenge eintippen.</p>`,
    v => api("POST", `/api/lager/picks/${p.id}/confirm`, { staff_id: v("pk-staff"), qty_units: +v("pk-qty") }), "Gepackt und bereitgestellt");
}
function lgDnDialog(p) {
  if (lgNeedStaff()) return;
  lgDialog("Lieferschein erstellen", `Für die gepackten ${p.qty_units} Versandstücke`,
    `<label class="fld">Erstellt von<select id="dn-staff">${staffOpts("versand")}</select></label>`,
    v => api("POST", `/api/lager/picks/${p.id}/delivery-note`, { staff_id: v("dn-staff") }), "Lieferschein erstellen");
}
function lgHandDialog(dn) {
  if (lgNeedStaff()) return;
  const m = isMuster(), g = isGuest(), t = (LG.tours || []).find(x => x.order_id === dn.order_id); // geplante Tour vorbelegen
  lgDialog(`Übergabe ${esc(dn.no)} an den Fahrer`, `${dn.packages} Packstücke`,
    `<label class="fld">Übergeben von<select id="ho-staff">${staffOpts("versand")}</select></label>
     <label class="fld">Fahrer<input id="ho-driver" value="${t ? esc(t.driver) : m || g ? "Sami Aydin" : ""}" autocomplete="off"></label>
     <label class="fld">Spedition<input id="ho-carrier" value="${t ? "" : m ? "Spedition Musterfahrt · Demo" : g ? "Spedition Muster" : ""}" autocomplete="off"></label>
     <label class="fld">Tour<input id="ho-tour" value="${t ? esc(t.no) : m ? "DEMO-T-07" : g ? "T-07" : ""}" autocomplete="off"></label>
     <label class="fld">Übergebene Packstücke<input id="ho-pk" type="number" min="1" step="1" value=""></label>`,
    v => api("POST", `/api/lager/delivery-notes/${dn.id}/handover`, { staff_id: v("ho-staff"), driver: v("ho-driver"), carrier: v("ho-carrier"), tour: v("ho-tour"), packages: +v("ho-pk") }), "Übergabe buchen");
}
function lgDelDialog(dn) {
  const lines = lgPickLines(LG.picks.find(p => p.id === dn.pick_id));
  const val = (id, k) => { const v = $(`[data-dl="${id}"][data-k="${k}"]`).value; return v === "" ? 0 : +v; };
  const row = l => ({ pick_line_id: l.id, damaged: val(l.id, "damaged"), missing: val(l.id, "missing") });
  lgDialog(`Zustellung ${esc(dn.no)} bestätigen`, "Nur mit Empfangsbestätigung des Kunden",
    `<label class="fld full">Angenommen von (Name beim Kunden)<input id="dl-rb" autocomplete="off"></label>
     ${lines.map(l => { const a = lgArt(l.article_id); return `<fieldset class="full dline"><legend>${esc(a.sku)} · ${esc(a.name)}</legend><span class="muted">Geliefert: ${esc(units(a.unit, l.qty_units))}${lgLot(l)}</span>
       <div class="three"><label class="fld">Bruch<input type="number" min="0" max="${l.qty_units}" step="1" inputmode="numeric" value="0" data-dl="${l.id}" data-k="damaged"></label>
       <label class="fld">Fehlt<input type="number" min="0" max="${l.qty_units}" step="1" inputmode="numeric" value="0" data-dl="${l.id}" data-k="missing"></label>
       <div class="fld">Angenommen<output data-ok="${l.id}">${l.qty_units}</output></div></div></fieldset>`; }).join("")}
     <label class="fld full">Bemerkung (z. B. Karton nass)<input id="dl-note" autocomplete="off" maxlength="500"></label>
     <p class="note full" style="margin:0" id="dl-sum" aria-live="polite"></p>`,
    v => {
      const rows = lines.map(row);
      const wrong = rows.find((r, i) => ![r.damaged, r.missing].every(n => Number.isInteger(n) && n >= 0) || r.damaged + r.missing > lines[i].qty_units);
      if (wrong) throw new Error(`${lgArt(lines[rows.indexOf(wrong)].article_id).sku}: Bruch und Fehlmenge müssen ganze Zahlen sein und dürfen zusammen nicht größer sein als die gelieferte Menge.`);
      return api("POST", `/api/lager/delivery-notes/${dn.id}/delivered`, { received_by: v("dl-rb"), lines: rows, note: v("dl-note") });
    }, "Zustellung bestätigen");
  const upd = () => {
    const bad = lines.map(row).reduce((x, r, i) => { const n = r.damaged + r.missing; $(`[data-ok="${lines[i].id}"]`).textContent = Math.max(0, lines[i].qty_units - n); return x + n; }, 0);
    $("#dl-sum").textContent = bad ? `${bad} ${bad === 1 ? "Packstück weicht" : "Packstücke weichen"} ab. Das Büro muss die Abweichung klären, erst danach entsteht die Rechnung.` : "Alles vollständig angenommen.";
  };
  document.querySelectorAll("#modalRoot [data-dl]").forEach(i => i.addEventListener("input", upd)); upd();
}
function lgClearDialog(dn) {
  const bad = lgPickLines(LG.picks.find(p => p.id === dn.pick_id)).filter(lgBad);
  lgDialog(`Abweichung zu ${esc(dn.no)} klären`, "Danach entsteht die Rechnung",
    `<div class="full plan"><b>Gemeldet bei der Zustellung</b><ul class="lots">${bad.map(l => { const a = lgArt(l.article_id); return `<li><b>${esc(a.sku)}</b>${lgLot(l)}: ${l.damaged_units} Bruch, ${l.missing_units} fehlt, angenommen ${l.qty_units - lgBad(l)} von ${esc(units(a.unit, l.qty_units))}</li>`; }).join("")}</ul>${dn.deviation_note ? `<span class="muted">${esc(dn.deviation_note)}</span>` : ""}</div>
     <label class="fld full">Wie wurde es geklärt?<textarea id="cl-note" rows="3" maxlength="500" placeholder="z. B. mit dem Kunden telefoniert, Bruch bestätigt"></textarea></label>
     <p class="note full" style="margin:0">Berechnet werden nur die angenommenen Mengen.</p>`,
    v => { if (!v("cl-note").trim()) throw new Error("Bitte kurz eintragen, wie die Abweichung geklärt wurde."); return api("POST", `/api/lager/delivery-notes/${dn.id}/clear`, { note: v("cl-note") }); }, "Als geklärt speichern");
}
function lgMasterDialog(kind) {
  if (kind === "art") return lgDialog("Artikel anlegen", "Erscheint auch in der Preisliste für Angebote",
    `<label class="fld">Artikelnummer<input id="ar-sku" autocomplete="off"></label><label class="fld">Bezeichnung<input id="ar-name" autocomplete="off"></label>
     <label class="fld">Verpackungseinheit<input id="ar-unit" value="Karton"></label><label class="fld">Inhalt je Einheit<input id="ar-per" type="number" min="1" step="1" value="1"></label>
     <label class="fld">Inhalt heißt<input id="ar-base" value="Stück"></label><label class="fld">Preis je Einheit netto (€)<input id="ar-price" type="number" min="0" step="0.01" value="0"></label>
     <label class="fld">Umsatzsteuer<select id="ar-vat"><option value="">Satz der Firma (${esc(+S.company.vat_rate)} %)</option><option value="7">7 % (Lebensmittel)</option><option value="19">19 %</option><option value="0">0 %</option></select></label>
     <label class="fld full" style="flex-direction:row;gap:8px;align-items:center"><input id="ar-batch" type="checkbox"> Charge und Mindesthaltbarkeit erfassen</label>`,
    v => api("POST", "/api/lager/articles", { sku: v("ar-sku"), name: v("ar-name"), unit: v("ar-unit"), per_unit: +v("ar-per"), base_unit: v("ar-base"), price: +v("ar-price"), track_batch: v("ar-batch"), vat_rate: v("ar-vat") === "" ? null : +v("ar-vat") }), "Anlegen");
  if (kind === "vat") {
    if (!LG.articles.length) return toast("Lege zuerst einen Artikel an.");
    return lgDialog("Steuersatz eines Artikels", "Gilt für neue Angebote und Aufträge. Bestehende Belege behalten ihren Satz.",
      `<label class="fld full">Artikel<select id="vt-art">${LG.articles.map(a => `<option value="${a.id}">${esc(a.sku)} · ${esc(a.name)} (jetzt ${+(a.vat_rate ?? S.company.vat_rate)} %)</option>`).join("")}</select></label>
       <label class="fld">Umsatzsteuer<select id="vt-rate"><option value="7">7 % (Lebensmittel)</option><option value="19">19 %</option><option value="0">0 %</option><option value="">Satz der Firma (${esc(+S.company.vat_rate)} %)</option></select></label>`,
      v => api("POST", `/api/lager/articles/${v("vt-art")}`, { vat_rate: v("vt-rate") === "" ? null : +v("vt-rate") }), "Speichern");
  }
  if (kind === "loc") return lgDialog("Lagerplatz anlegen", "Zum Beispiel A-03 für Halle A, Regal 03",
    `<label class="fld">Kürzel<input id="lo-code" autocomplete="off"></label><label class="fld">Beschreibung<input id="lo-name" autocomplete="off"></label>
     <label class="fld">Art<select id="lo-kind"><option value="lager">Lagerplatz</option><option value="versand">Bereitstellung Versand</option></select></label>`,
    v => api("POST", "/api/lager/locations", { code: v("lo-code"), name: v("lo-name"), kind: v("lo-kind") }), "Anlegen");
  if (kind === "staff") return lgDialog("Person im Lager-Team", "Für die Zuordnung, wer was gebucht hat. Braucht keinen eigenen Zugang.",
    `<label class="fld">Name<input id="st-name" autocomplete="off"></label><label class="fld">Aufgabe<input id="st-role" placeholder="Wareneingang, Kommissionierung oder Versand" autocomplete="off"></label>`,
    v => api("POST", "/api/lager/staff", { name: v("st-name"), role: v("st-role") }), "Anlegen");
  if (kind === "po") {
    if (!LG.articles.length) return toast("Lege zuerst einen Artikel an.");
    return lgDialog("Einkaufsbestellung", "Ware, die vom Lieferanten erwartet wird",
      `<label class="fld full">Artikel<select id="po-art">${LG.articles.map(a => `<option value="${a.id}">${esc(a.sku)} · ${esc(a.name)}</option>`).join("")}</select></label>
       <label class="fld">Lieferant<input id="po-sup" autocomplete="off"></label><label class="fld">Menge (Einheiten)<input id="po-qty" type="number" min="1" step="1" value="1"></label>
       <label class="fld">Erwartet am<input id="po-exp" type="date"></label>`,
      v => api("POST", "/api/lager/purchase-orders", { article_id: v("po-art"), supplier: v("po-sup"), qty_units: +v("po-qty"), expected: v("po-exp") }), "Bestellen");
  }
}
function musterDialog() {
  modal(`<header><div><h2>Musterlauf Oliven anlegen</h2><div class="muted" style="font-size:12.5px">Für die Vorführung, alle Daten sind erfunden</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="mu-err" hidden></p>
  <p style="margin:0 0 10px">Angelegt wird die Musterfirma „Musterhandel West · Demo“ mit Artikel DEMO-OL-01, den Plätzen A-03 und V-01, dem Lager-Team, der Einkaufsbestellung DEMO-BE-1001 über 10 Kartons und dem Kundenauftrag über 4 Kartons für „Musterladen West · Demo“. Der Bestand für diesen Auftrag startet bei null.</p>
  <p style="margin:0 0 10px">Dazu kommt ein Zugang für die Geschäftsführung mit der Rolle Mitarbeiter. Gibt es schon eine Musterfirma, wird sie samt Gast-Zugang ersetzt. Echte Firmen bleiben unberührt.</p>
  <label class="check"><input type="checkbox" id="mu-two" checked> <span>Zweiten Auftrag mit drei Artikeln anlegen („Musterladen Mitte · Demo“: Oliven, Ajvar, Bulgur). Der Ajvar liegt in zwei Chargen im Lager, zugeteilt wird zuerst das kürzere Mindesthaltbarkeitsdatum.</span></label>
  <label class="fld">E-Mail für den Gast-Zugang<input id="mu-email" value="geschaeftsfuehrung@musterhandel.demo" autocomplete="off"></label></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="mu-save">Musterlauf anlegen</button></footer>`);
  $("#mu-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    try {
      const r = await api("POST", "/api/admin/musterlauf", { guestEmail: $("#mu-email").value.trim(), zweiter: $("#mu-two").checked });
      await refreshMe(); if (S) await loadAdmin(); else MUSTER_PENDING = r.companyId;
      if (r.tempPassword) credentialsModal("Musterlauf ist angelegt", r.guestEmail, r.tempPassword,
        `<p class="note">Kundenauftrag <b>${esc(r.orderNo)}</b>${r.secondOrderNo ? ` und <b>${esc(r.secondOrderNo)}</b> warten` : " wartet"} im Bereich „Lager &amp; Versand“. Melde dich vor dem Termin einmal mit diesem Zugang an und wähle ein eigenes Passwort. Danach ist er vorführbereit.</p>`);
      else { closeModal(); toast(`Musterlauf angelegt. ${r.guestEmail} hatte schon einen Zugang und sieht die Musterfirma jetzt.`); }
    } catch (e) { showErr("#mu-err", e.message); ev.target.disabled = false; }
  });
}

/* ---------- Formulare: Kunde, Angebot ---------- */
function customerForm(c) {
  const edit = !!c;
  c = c || { name: "", contact: "", email: "", phone: "", street: "", zip: "", city: S.company.city || "", source: "Telefon", consent: false, note: "" };
  modal(`<header><div><h2>${edit ? "Kunde bearbeiten" : "Neuer Kunde"}</h2>${edit ? "" : `<div class="muted" style="font-size:12.5px">Einmal eingeben, danach wird alles wiederverwendet</div>`}</div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="cf-err" hidden></p>
   <div class="fgrid">
    <label class="fld full">Name oder Firma *<input id="cf-name" value="${esc(c.name)}" autocomplete="off"></label>
    <label class="fld">Ansprechpartner<input id="cf-contact" value="${esc(c.contact)}" autocomplete="off"></label>
    <label class="fld">Telefon<input id="cf-phone" value="${esc(c.phone)}" autocomplete="off"></label>
    <label class="fld full">E-Mail<input id="cf-email" type="email" value="${esc(c.email)}" autocomplete="off"></label>
    <label class="fld full">Straße und Hausnummer<input id="cf-street" value="${esc(c.street)}" autocomplete="off"></label>
    <label class="fld">PLZ<input id="cf-zip" value="${esc(c.zip)}" autocomplete="off"></label>
    <label class="fld">Ort<input id="cf-city" value="${esc(c.city)}" autocomplete="off"></label>
    <label class="fld">Wie kam der Kontakt?<select id="cf-source">${S.catalog.sources.map(s => `<option ${c.source === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
    ${edit ? "" : `<label class="fld">Gewünschte Leistung<select id="cf-svc"><option value="">Noch offen</option>${S.services.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>`}
    <label class="fld">Zahlungsziel (Tage)<input id="cf-pay_days" type="number" min="0" max="180" step="1" placeholder="${S.company.pay_days} wie in der Firma" value="${esc(c.pay_days ?? "")}"></label>
    <label class="fld full">Notiz<textarea id="cf-note" rows="2">${esc(c.note)}</textarea></label>
    <label class="check full"><input type="checkbox" id="cf-consent" ${c.consent ? "checked" : ""}> <span>Kunde ist einverstanden, dass seine Daten gespeichert werden (DSGVO)</span></label>
   </div>${edit || S.services.length ? "" : `<p class="note">Tipp: Richte zuerst Leistungen ein, dann bereitet das System automatisch ein Angebot vor.</p>`}</div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="cf-save">${edit ? "Speichern" : "Kunde anlegen"}</button></footer>`);
  $("#cf-save").addEventListener("click", async ev => {
    const v = id => $("#cf-" + id).value;
    const f = { name: v("name"), contact: v("contact"), phone: v("phone"), email: v("email"), street: v("street"), zip: v("zip"), city: v("city"), source: v("source"), note: v("note"), pay_days: v("pay_days"), consent: $("#cf-consent").checked, serviceId: $("#cf-svc")?.value || null };
    if (!f.name.trim()) return showErr("#cf-err", "Bitte einen Namen eingeben.");
    ev.target.disabled = true;
    try {
      if (edit) { await api("PUT", `/api/customers/${c.id}`, f); closeModal(); toast("Gespeichert."); }
      else { const r = await api("POST", "/api/customers", f); closeModal(); toast(r.draft ? `${f.name} ist angelegt (${r.no}). Angebotsentwurf ${r.draft} wartet im Cockpit.` : `${f.name} ist angelegt (${r.no}).`); }
      await refresh();
    } catch (e) { showErr("#cf-err", e.message); ev.target.disabled = false; }
  });
}
function offerForm(cid) {
  const list = S.customers.filter(c => !c.anonymized);
  if (!list.length) { toast("Lege zuerst einen Kunden an."); return; }
  const svc = S.services;
  modal(`<header><div><h2>Neues Angebot</h2><div class="muted" style="font-size:12.5px">Preis kommt aus der Preisliste, du kannst ihn anpassen</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="of-err" hidden></p><div class="fgrid">
   <label class="fld full">Kunde<select id="of-c">${list.map(c => `<option value="${c.id}" ${c.id === cid ? "selected" : ""}>${esc(c.name)} (${esc(c.no)})</option>`).join("")}</select></label>
   <label class="fld full">Leistung<input id="of-s" list="of-list" value="${esc(svc[0]?.name || "")}" autocomplete="off"><datalist id="of-list">${svc.map(s => `<option value="${esc(s.name)}">`).join("")}</datalist></label>
   <label class="fld">Menge<input id="of-q" type="number" min="0.01" step="any" inputmode="decimal" value="1"></label>
   <label class="fld">Einzelpreis netto (€)<input id="of-p" type="number" min="0" step="0.01" value="${svc[0]?.price ?? 0}"></label>
  </div><p class="note" id="of-sum"></p></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="of-save">Angebot erstellen</button></footer>`);
  const rate = S.company.small_business ? 0 : +S.company.vat_rate;
  const upd = () => { const net = (+$("#of-p").value || 0) * (+$("#of-q").value || 0); $("#of-sum").textContent = `Netto ${eur2(net)}${rate ? `, zzgl. ${rate} % USt. = ${eur2(net * (1 + rate / 100))}` : ""}`; };
  $("#of-s").addEventListener("change", () => { const s = svc.find(x => x.name === $("#of-s").value); if (s) $("#of-p").value = s.price; upd(); });
  $("#of-q").addEventListener("input", upd); $("#of-p").addEventListener("input", upd); upd();
  $("#of-save").addEventListener("click", async ev => {
    ev.target.disabled = true;
    const s = svc.find(x => x.name === $("#of-s").value);
    try {
      const r = await api("POST", "/api/documents", { customerId: $("#of-c").value, service: $("#of-s").value, unit: s?.unit || "Pauschal", qty: +$("#of-q").value, price: +$("#of-p").value });
      closeModal(); toast(`Angebot ${r.no} ist als Entwurf angelegt. Gib es frei, um es zu senden.`); await refresh();
    } catch (e) { showErr("#of-err", e.message); ev.target.disabled = false; }
  });
}
/* Auftrag direkt anlegen, mit mehreren Positionen */
async function orderForm(cid) {
  const list = S.customers.filter(c => !c.anonymized);
  if (!list.length) { toast("Lege zuerst einen Kunden an."); return; }
  if (!LG) try { LG = await api("GET", "/api/lager"); } catch (e) { return toast(e.message); }
  const svcOf = a => S.services.find(s => s.name === a.sku || s.name.startsWith(a.sku + " "));
  const other = S.services.filter(s => !LG.articles.some(a => svcOf(a) === s));
  if (!LG.articles.length && !other.length) { toast("Lege zuerst einen Artikel oder eine Leistung an."); return; }
  const opts = `<option value="">Bitte wählen</option>${LG.articles.length ? `<optgroup label="Artikel">${LG.articles.map(a => `<option value="a:${a.id}">${esc(a.sku)} · ${esc(a.name)}</option>`).join("")}</optgroup>` : ""}${other.length ? `<optgroup label="Leistungen">${other.map(s => `<option value="s:${s.id}">${esc(s.name)}</option>`).join("")}</optgroup>` : ""}`;
  const row = () => `<div class="oline" role="group" aria-label="Position"><label class="fld">Artikel oder Leistung<select data-o="item">${opts}</select></label><label class="fld"><span data-o="unit">Menge</span><input data-o="qty" type="number" min="1" step="1" inputmode="numeric" value="1"></label><label class="fld">Einzelpreis netto (€)<input data-o="price" type="number" min="0" step="0.01" inputmode="decimal"></label><button class="btn small" type="button" data-o="del" aria-label="Position entfernen">Entfernen</button></div>`;
  modal(`<header><div><h2>Auftrag anlegen</h2><div class="muted" style="font-size:12.5px">Ohne Angebot, direkt in Arbeit</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="or-err" role="alert" hidden></p><div class="fgrid">
   <label class="fld full">Kunde<select id="or-c">${list.map(c => `<option value="${c.id}" ${c.id === cid ? "selected" : ""}>${esc(c.name)} (${esc(c.no)})</option>`).join("")}</select></label>
   <label class="fld">Bestellnummer des Kunden<input id="or-ref" autocomplete="off" maxlength="80"></label>
   <label class="fld">Lieferhinweis<input id="or-hint" autocomplete="off" maxlength="300"></label></div>
   <div id="or-lines">${row()}</div><button class="btn small" type="button" id="or-add">+ Position</button><p class="note" id="or-sum" aria-live="polite"></p></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="or-save">Auftrag anlegen</button></footer>`, true);
  const key = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join(""); // einmal je Formular
  const box = $("#or-lines"), f = (r, k) => r.querySelector(`[data-o="${k}"]`);
  const pickOf = r => { const [t, id] = f(r, "item").value.split(":"); return t === "a" ? { a: lgArt(id), s: svcOf(lgArt(id)) } : t === "s" ? { s: S.services.find(x => x.id === id) } : null; };
  const upd = () => { const net = [...box.children].reduce((x, r) => x + (+f(r, "qty").value || 0) * (+f(r, "price").value || 0), 0); $("#or-sum").textContent = `Summe netto ${eur2(net)}`; };
  box.addEventListener("change", e => {
    if (e.target.dataset.o !== "item") return;
    const r = e.target.closest(".oline"), x = pickOf(r);
    f(r, "price").value = x?.s ? (+x.s.price).toFixed(2) : ""; f(r, "unit").textContent = x ? `Menge (${x.a?.unit || x.s.unit})` : "Menge";
    f(r, "qty").step = x && !x.a ? "any" : "1"; upd();
  });
  box.addEventListener("input", upd);
  box.addEventListener("click", e => { if (e.target.dataset.o !== "del") return; if (box.children.length > 1) e.target.closest(".oline").remove(); else toast("Ein Auftrag braucht mindestens eine Position."); upd(); });
  $("#or-add").addEventListener("click", () => { box.insertAdjacentHTML("beforeend", row()); f(box.lastElementChild, "item").focus(); });
  $("#or-save").addEventListener("click", async ev => {
    const lines = [];
    for (const [i, r] of [...box.children].entries()) {
      const x = pickOf(r), qty = +f(r, "qty").value, price = f(r, "price").value;
      if (!x) return showErr("#or-err", `Position ${i + 1}: bitte einen Artikel oder eine Leistung wählen.`);
      if (!(qty > 0) || (x.a && !Number.isInteger(qty))) return showErr("#or-err", `Position ${i + 1}: bitte eine gültige Menge eingeben.`);
      lines.push({ ...(x.a ? { article_id: x.a.id, unit: x.a.unit } : { service: x.s.name, unit: x.s.unit }), qty, ...(price === "" ? {} : { price: +price }) });
    }
    ev.target.disabled = true;
    try {
      const r = await api("POST", "/api/orders", { customerId: $("#or-c").value, ref: $("#or-ref").value, ship_hint: $("#or-hint").value, lines, request_key: key });
      closeModal(); toast(r.message || `Auftrag ${r.no} ist angelegt.`); await refresh();
    } catch (e) { showErr("#or-err", e.message); ev.target.disabled = false; }
  });
  upd();
}
/* Aufträge aus dem Warenwirtschaftsprogramm einlesen: erst prüfen, dann übernehmen */
function importForm() {
  modal(`<header><div><h2>Aufträge einlesen</h2><div class="muted" style="font-size:12.5px">CSV-Datei aus dem Warenwirtschaftsprogramm. Erst prüfen, dann übernehmen.</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="im-err" role="alert" hidden></p>
   <label class="fld">CSV-Datei wählen<input id="im-file" type="file" accept=".csv,.txt,text/csv,text/plain"></label>
   <label class="fld">oder hier einfügen<textarea id="im-csv" rows="6" spellcheck="false" class="mono" placeholder="bestellnummer;kunde;artikel;menge;preis"></textarea></label>
   <p class="note" style="margin:0 0 10px">Spalten: bestellnummer, kunde (Kundennummer oder genauer Name), artikel, menge, preis (darf fehlen). Zeilen mit gleicher Bestellnummer und gleichem Kunden werden ein Auftrag. <button class="linkbtn" type="button" id="im-sample">Beispiel-CSV herunterladen</button></p>
   <div id="im-out" aria-live="polite"></div></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn" type="button" id="im-check">Prüfen</button><button class="btn primary" type="button" id="im-save" disabled>Übernehmen</button></footer>`, true);
  const out = $("#im-out"), save = $("#im-save"), ta = $("#im-csv"), err = $("#im-err");
  const reset = () => { save.disabled = true; save.textContent = "Übernehmen"; out.innerHTML = ""; err.hidden = true; };
  ta.addEventListener("input", reset);
  const check = async () => {
    reset();
    if (!ta.value.trim()) return showErr("#im-err", "Bitte eine Datei wählen oder den Inhalt einfügen.");
    const csv = ta.value;
    try {
      const r = await api("POST", "/api/orders/import", { csv, dryRun: true });
      if (ta.value !== csv || !out.isConnected) return;
      const n = a => r.orders.filter(o => o.action === a).length, pill = { neu: ["neu", "green"], "schon da": ["schon da", ""], fehler: ["Fehler", "crit"] };
      out.innerHTML = `<p style="margin:0 0 6px"><b>${n("neu")} neu</b>, ${n("schon da")} schon da, ${n("fehler")} mit Fehler. Noch ist nichts gespeichert.</p><ul class="imp">${r.orders.map(o => `<li><div class="h"><span class="pill ${(pill[o.action] || [])[1] || ""}">${esc((pill[o.action] || [o.action])[0])}</span><b>${esc(o.ref || "ohne Bestellnummer")}</b><span>${esc(o.customer)} · ${o.lines} ${o.lines === 1 ? "Position" : "Positionen"}${o.order_no ? ` · ${esc(o.order_no)}` : ""}</span></div>${(o.errors || []).map(e => `<p class="err" style="margin:2px 0 0">${esc(e)}</p>`).join("")}</li>`).join("")}</ul>`;
      save.disabled = !n("neu"); save.textContent = n("neu") ? `${n("neu")} ${n("neu") === 1 ? "Auftrag" : "Aufträge"} übernehmen` : "Nichts zu übernehmen";
    } catch (e) { showErr("#im-err", e.message); }
  };
  $("#im-check").addEventListener("click", check);
  if (isGuest() && tourNow().id === "import") { ta.value = S.tour.csv; check(); }
  $("#im-file").addEventListener("change", async e => {
    const file = e.target.files[0]; if (!file) return;
    const buf = await file.arrayBuffer();
    // Excel speichert oft nicht in UTF-8, dann als Windows-Zeichensatz lesen
    try { ta.value = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (_) { ta.value = new TextDecoder("windows-1252").decode(buf); }
    check();
  });
  $("#im-sample").addEventListener("click", async () => {
    if (!LG) try { LG = await api("GET", "/api/lager"); } catch (e) { return toast(e.message); }
    const c = S.customers.find(x => !x.anonymized)?.no || "KD-1001", arts = LG.articles.slice(0, 3).map(a => a.sku);
    const text = "\ufeff" + ["bestellnummer;kunde;artikel;menge;preis", ...(arts.length ? arts : ["ARTIKEL-1", "ARTIKEL-2"]).map((x, i) => `B-1001;${c};${x};${i + 2};`)].join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); a.download = "Beispiel-Auftraege.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try { const r = await api("POST", "/api/orders/import", { csv: ta.value, dryRun: false }); const bad = r.orders.filter(o => o.action === "fehler").length; closeModal(); toast(`${r.created} ${r.created === 1 ? "Auftrag" : "Aufträge"} übernommen.${bad ? ` ${bad} mit Fehler wurden nicht angelegt.` : ""}`); await refresh(); }
    catch (e) { showErr("#im-err", e.message); save.disabled = false; }
  });
}
function showCustomer(c) {
  if (!c) return;
  const ds = S.documents.filter(b => b.customer_id === c.id);
  const addr = [c.street, [c.zip, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  modal(`<header><div><h2>${esc(c.name)}</h2><div class="muted">${esc(c.no)} · ${stagePill(c.stage)}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body">${[["Ansprechpartner", c.contact], ["E-Mail", c.email], ["Telefon", c.phone], ["Anschrift", addr], ["Quelle", c.source], ["Erfasst am", fmtD(c.created_at)], ["Einwilligung", c.consent ? `liegt vor seit ${fmtD(c.consent_at)}` : "keine"], ["Notiz", c.note]].filter(([, v]) => v).map(([k, v]) => `<div class="drawer-row"><span>${k}</span><span>${esc(v)}</span></div>`).join("")}
   ${c.anonymized ? `<p class="note">Die Kontaktdaten wurden auf Wunsch gelöscht (Art. 17 DSGVO). Name und Belege bleiben wegen der Aufbewahrungspflicht.</p>` : ""}
   <h2 style="font-size:14px;margin:18px 0 6px">Belege</h2>
   ${ds.length ? `<div class="tbl-wrap" style="margin:0"><table><tbody>${ds.map(b => `<tr><td class="num">${esc(b.no)}</td><td class="muted">${esc(b.service)}</td><td class="r num">${eur2(b.gross)}</td><td>${docPill(b)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Noch keine Belege.</div>`}
  </div><footer>${!c.anonymized && S.ki ? `<button class="btn" type="button" data-kicust="${c.id}">Anfrage mit KI bearbeiten</button>` : ""}${!c.anonymized ? `<button class="btn" type="button" id="cd-edit">Bearbeiten</button>${isGuest() ? "" : `<button class="btn" type="button" id="cd-times">Lieferzeiten</button>`}<button class="btn" type="button" id="cd-offer">+ Angebot</button><button class="btn" type="button" id="cd-order">+ Auftrag</button>` : ""}<button class="btn primary" type="button" data-close>Fertig</button></footer>`);
  $("#cd-edit")?.addEventListener("click", () => customerForm(c));
  $("#cd-times")?.addEventListener("click", () => CosTouren.times({ api, toast, dialog: lgDialog }, c.id, c.name));
  $("#cd-offer")?.addEventListener("click", () => offerForm(c.id));
  $("#cd-order")?.addEventListener("click", () => orderForm(c.id));
}

/* ---------- Einrichtungs-Assistent ---------- */
let W = null;
function openWizard() {
  const c = S.company;
  W = { step: 0, start: Date.now(), name: c.name || "", street: c.street || "", zip: c.zip || "", city: c.city || "", email: c.email || "", phone: c.phone || "", preset: c.preset || "handwerk",
    tax_no: c.tax_no || "", vat_id: c.vat_id || "", iban: c.iban || "", bank: c.bank || "", small_business: !!c.small_business,
    services: S.services.length ? S.services.map(s => [s.name, s.price, s.unit, s.id]) : PRESETS()[c.preset || "handwerk"].services.map(x => x.slice()) };
  drawWizard();
}
function drawWizard() {
  const steps = ["Firma", "Branche", "Leistungen & Preise", "Rechnungsangaben", "Fertig"]; let body = "";
  const inp = (k, label, extra = "", type = "text") => `<label class="fld ${extra}">${label}<input data-w="${k}" type="${type}" value="${esc(W[k])}" autocomplete="off"></label>`;
  if (W.step === 0) body = `<p class="err" id="w-err" hidden></p><div class="form-grid">${inp("name", "Firmenname *", "full")}${inp("street", "Straße und Hausnummer", "full")}${inp("zip", "PLZ")}${inp("city", "Ort")}${inp("email", "E-Mail der Firma", "", "email")}${inp("phone", "Telefon")}</div><p class="note">Alles wird nur ein Mal eingegeben und erscheint dann auf Angeboten, Rechnungen und E-Mails.</p>`;
  if (W.step === 1) body = `<div class="choice">${Object.entries(PRESETS()).map(([k, p]) => `<button type="button" data-preset="${k}" class="${W.preset === k ? "on" : ""}"><b>${esc(p.label)}</b><span>${esc(p.desc)}</span></button>`).join("")}</div><p class="note">Die Branche lädt passende Leistungen und Texte. Alles lässt sich im nächsten Schritt ändern.</p>`;
  if (W.step === 2) body = `<div class="svc-row muted" style="font-size:12px"><span>Leistung</span><span>Preis netto (€)</span><span>Einheit</span></div>${W.services.map((s, i) => `<div class="svc-row"><input data-svc="${i}" data-k="0" value="${esc(s[0])}" aria-label="Leistung ${i + 1}"><input data-svc="${i}" data-k="1" type="number" min="0" step="0.01" value="${s[1]}" aria-label="Preis ${i + 1}"><input data-svc="${i}" data-k="2" value="${esc(s[2])}" aria-label="Einheit ${i + 1}"></div>`).join("")}<div style="display:flex;gap:8px;margin-top:4px"><button class="btn small" type="button" data-svcadd>+ Leistung</button>${W.services.length > 1 ? `<button class="btn small" type="button" data-svcdel>Letzte entfernen</button>` : ""}</div><p class="note">Aus dieser Preisliste entstehen automatisch Angebote.</p>`;
  if (W.step === 3) body = `<div class="form-grid">${inp("tax_no", "Steuernummer")}${inp("vat_id", "USt-IdNr. (falls vorhanden)")}${inp("iban", "IBAN")}${inp("bank", "Bank")}<label class="check full"><input type="checkbox" data-w="small_business" ${W.small_business ? "checked" : ""}> <span>Kleinunternehmer nach § 19 UStG (keine Umsatzsteuer)</span></label></div><p class="note">Ohne Steuernummer und Anschrift sind Rechnungen nicht gültig. Du kannst das auch später unter „Firma & Preise“ ergänzen.</p>`;
  if (W.step === 4) body = `<div class="done-banner"><div class="big num">${W.took}</div><div><b>${esc(W.name)} ist eingerichtet</b><div class="muted">Minuten:Sekunden. Gespeichert und für alle Zugänge der Firma sichtbar.</div></div></div><ul class="steps" style="margin-top:12px">${["Firmendaten gespeichert", "Branchenvorlage geladen", "Preisliste mit " + W.services.length + " Leistungen angelegt", "Rechnungsangaben hinterlegt", "Automatisierungen aktiv"].map(x => `<li class="done"><span class="s">✓</span><span>${x}</span><span></span></li>`).join("")}</ul><p class="note">Nächster Schritt: Mit „+ Neuer Kunde“ den ersten Kunden anlegen.</p>`;
  modal(`<div class="wiz-prog">${steps.map((s, i) => `<i class="${i <= W.step ? "on" : ""}"></i>`).join("")}</div><header><div><div class="muted" style="font-size:12.5px">Schritt ${W.step + 1} von ${steps.length}</div><h2>${steps[W.step]}</h2></div><button class="btn small x" type="button" data-close>Schließen</button></header><div class="body">${body}</div><footer>${W.step > 0 && W.step < 4 ? `<button class="btn" type="button" data-wiz="back">Zurück</button>` : ""}<button class="btn primary" type="button" data-wiz="next">${W.step === 3 ? "Speichern und abschließen" : W.step === 4 ? "Zum Cockpit" : "Weiter"}</button></footer>`);
  const m = $("#modalRoot");
  m.querySelectorAll("[data-w]").forEach(el => el.addEventListener(el.type === "checkbox" ? "change" : "input", () => { W[el.dataset.w] = el.type === "checkbox" ? el.checked : el.value; }));
  m.querySelectorAll("[data-preset]").forEach(b => b.addEventListener("click", () => { W.preset = b.dataset.preset; W.services = PRESETS()[W.preset].services.map(x => x.slice()); drawWizard(); }));
  m.querySelectorAll("[data-svc]").forEach(i => i.addEventListener("input", () => { const n = +i.dataset.svc, k = +i.dataset.k; W.services[n][k] = k === 1 ? Math.max(0, +i.value || 0) : i.value; }));
  m.querySelector("[data-svcadd]")?.addEventListener("click", () => { W.services.push(["", 0, "Pauschal"]); drawWizard(); });
  m.querySelector("[data-svcdel]")?.addEventListener("click", () => { W.services.pop(); drawWizard(); });
  m.querySelectorAll("[data-wiz]").forEach(b => b.addEventListener("click", async () => {
    if (b.dataset.wiz === "back") { W.step--; drawWizard(); return; }
    if (W.step === 0 && !W.name.trim()) { showErr("#w-err", "Bitte den Firmennamen eingeben."); return; }
    if (W.step === 2) { W.services = W.services.filter(s => String(s[0]).trim()); if (!W.services.length) { toast("Bitte mindestens eine Leistung eintragen."); W.services = [["", 0, "Pauschal"]]; drawWizard(); return; } }
    if (W.step === 4) { closeModal(); location.hash = "#cockpit"; await refresh(); return; }
    if (W.step === 3) {
      b.disabled = true;
      try {
        const c = S.company;
        await api("PUT", "/api/company", { ...c, name: W.name, street: W.street, zip: W.zip, city: W.city, email: W.email, phone: W.phone, preset: W.preset, tax_no: W.tax_no, vat_id: W.vat_id, iban: W.iban, bank: W.bank, small_business: W.small_business, vat_rate: c.vat_rate, website_hero: c.website_hero || PRESETS()[W.preset].hero });
        await api("PUT", "/api/services", { services: W.services.map(([name, price, unit, id]) => ({ id: id || null, name, price, unit })) });
        await api("POST", "/api/setup/finish");
        const s = Math.round((Date.now() - W.start) / 1000); W.took = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
        await refresh(true);
      } catch (e) { toast(e.message); b.disabled = false; return; }
    }
    W.step++; drawWizard();
  }));
}

/* ---------- Rahmen ---------- */
function shell() {
  const comps = ME.companies;
  const cid = ME.companyId;
  const inList = comps.some(c => c.id === cid);
  $("#root").innerHTML = `<div class="app">
  <aside class="side">
    <div class="brand"><div class="logo" id="logoChar">C</div><div><b id="brandName">Company OS</b><small id="brandSub"></small></div></div>
    <nav class="nav" id="nav"></nav>
    <div class="side-foot"><div class="who">
      ${comps.length > 1 || !inList ? `<select id="coSwitch" aria-label="Firma wechseln">${!inList && S ? `<option value="${S.company.id}" selected>${esc(S.company.name)} (Admin)</option>` : ""}${comps.map(c => `<option value="${c.id}" ${c.id === cid ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>` : ""}
      ${isGuest() ? "" : `<a class="linkbtn" href="/app/" style="text-align:left">Handy-App öffnen</a>`}
      ${isGuest() ? "" : `<button class="linkbtn" type="button" data-demo style="text-align:left">${comps.some(c => c.is_demo) ? "Beispielfirma neu erzeugen" : "Beispielfirma öffnen"}</button>`}
      <div class="me"><b title="${isGuest() ? "" : esc(ME.user.email)}">${esc(ME.user.name || ME.user.email)}</b><button class="linkbtn" type="button" data-logout>${isGuest() ? "Demo beenden" : "Abmelden"}</button></div>
    </div></div>
  </aside>
  <div class="main">
    <header class="top">
      <div><h1 id="viewTitle"></h1><div class="sub" id="viewSub"></div></div>
      <div class="spacer"></div>
      <span class="demo-tag" id="demoTag" hidden>Beispielfirma</span>
      <span class="clock num" id="clock"></span>
      <button class="btn" id="newBtn" type="button" data-new="kunde">+ Neuer Kunde</button>
      <button class="btn primary" id="wizBtn" type="button" data-wizard>Einrichtung</button>
    </header>
    ${isGuest() ? `<section class="tour" id="tour" aria-label="Rundgang"></section>` : ""}
    <main class="view" id="view"></main>
  </div></div>`;
}
function render() {
  if (!S) return;
  if (!$("#view")) shell();
  const vs = views();
  if (!vs.some(v => v.id === cur)) cur = "cockpit";
  const v = vs.find(x => x.id === cur), dc = decisions().length;
  $("#nav").innerHTML = vs.map(x => x.sep ? `<div class="sep"></div>` : `<a href="#${x.id}" class="${x.id === cur ? "on" : ""}">${x.ic}<span>${x.t}</span>${x.id === "cockpit" && dc ? `<span class="count num">${dc}</span>` : ""}</a>`).join("");
  $("#viewTitle").textContent = v.t; $("#viewSub").textContent = v.sub;
  const n = now(); $("#clock").textContent = `${WD[n.getDay()]} ${fmtD(n)}`;
  $("#brandName").textContent = S.company.name;
  $("#brandSub").textContent = (PRESETS()[S.company.preset]?.label || "Firmensystem") + (isOwner() ? " · Inhaber" : " · Mitarbeiter");
  $("#logoChar").textContent = (S.company.name.trim()[0] || "C").toUpperCase();
  $("#demoTag").hidden = !S.company.is_demo; if (isGuest()) $("#demoTag").textContent = "Demo";
  $("#wizBtn").hidden = !isOwner();
  document.title = `${v.t} · ${S.company.name}`;
  drawTour();
  const view = $("#view");
  // Die Formular-Vorschau nicht neu laden, solange man auf der Website-Seite bleibt
  const key = cur + ":" + S.company.id + (cur === "ki" ? ":" + S.customers.length : "");
  if ((cur === "website" || cur === "ki" || (cur === "chatbot" && CB)) && view.dataset.key === key) return;
  // Schichtplan und Schulungen zeichnet team.js selbst
  if (cur === "schichten" || cur === "schulung") {
    if (view.dataset.key === key) { CosTeam.refresh(); return; }
    view.dataset.key = key;
    view.innerHTML = `${banner()}<div></div>`;
    CosTeam.render(view.lastChild, { api, toast, me: ME.user, role: S.role, company: S.company, tabs: cur === "schulung" ? ["schulung"] : ["plan", "tausch", "frei"] });
    return;
  }
  if (cur === "touren") {
    if (view.dataset.key === key) { CosTouren.refresh(); return; }
    view.dataset.key = key;
    view.innerHTML = `${banner()}<div></div>`;
    CosTouren.render(view.lastChild, { api, toast, copy: copyText, dialog: lgDialog, modal, company: S.company });
    return;
  }
  // Die Gewinn-Auswertung zeichnet gewinn.js selbst, damit eingetippte Preise beim Aktualisieren stehen bleiben
  if (cur === "gewinn") {
    if (view.dataset.key === key) return;
    view.dataset.key = key;
    view.innerHTML = `${banner()}<div class="gw"></div>`;
    CosGewinn.render(view.lastChild, { api, toast });
    return;
  }
  view.dataset.key = key;
  const ae = document.activeElement, fid = ae && ae.id && view.contains(ae) ? ae.id : null, sel = fid && ("selectionStart" in ae) ? [ae.selectionStart, ae.selectionEnd] : null, sy = window.scrollY;
  view.innerHTML = { cockpit: vCockpit, kunden: vKunden, belege: vBelege, lager: vLager, regal: () => banner() + REGAL.view(), ki: vKi, automatik: vAuto, website: vWebsite, chatbot: vChatbot, datenschutz: vDS, team: vTeam, portal: vPortal, einstellungen: vSettings, konto: vKonto, admin: vAdmin }[cur]();
  if (fid) { const el = document.getElementById(fid); if (el) { el.focus({ preventScroll: true }); try { if (sel && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]); } catch (_) {} } }
  window.scrollTo(0, sy);
}
function route() { const h = location.hash.slice(1); cur = h || "cockpit"; CB = null; if (cur === "team") TEAM = null; if (cur === "admin") ADMIN = null; if (cur === "portal") PORTAL = null; if (cur === "ki" && KIV) { if (!KIV.res && !KIV.busy) KIV.st = null; const v = $("#view"); if (v) v.dataset.key = ""; } if (!isGuest() && (cur === "lager" || cur === "belege")) LG = null; if (cur === "regal") REGAL.reset(); render(); }
window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });

/* ---------- Rundgang für Demo-Besucher ---------- */
// Der Stand kommt aus den echten Buchungen. Nur „gesehen“ (Auskunft, Export, Rückruf) merkt sich die Seite.
let seen = {};
const seenKey = () => "cos-tour-" + S.company.id;
function setSeen(id, v) { seen[id] = v; try { sessionStorage.setItem(seenKey(), JSON.stringify(seen)); } catch (_) {} }
const TOUR = [
  { id: "import", t: "Bestellung einlesen", d: () => `Musterladen Mitte bestellt 40 Kartons: 10 Oliven, 18 Ajvar, 12 Bulgur. Die Datei kommt aus dem Warenwirtschaftsprogramm, niemand tippt sie ab.`, cta: "Bestellung einlesen",
    dlg: /^Aufträge einlesen/, hint: "Die Beispieldatei ist schon eingefügt und geprüft. Klicken Sie unten auf „1 Auftrag übernehmen“.", go: () => importForm() },
  { id: "alloc", t: "Ware zuteilen", d: () => `Das System sucht die Kartons mit dem kürzesten Haltbarkeitsdatum heraus und reserviert sie.`, cta: "Ware zuteilen",
    dlg: /^Ware für/, hint: "Beim Ajvar reicht die erste Charge nicht. Das System nimmt 11 Kartons aus AJ-0412 und 7 aus der nächsten Charge.", go: x => lgAllocDialog(x.o) },
  { id: "pick", t: "Packen", d: () => `Deniz packt die Ware und zählt nach. Stimmt die Zahl nicht, geht es nicht weiter.`, cta: "Packen bestätigen",
    dlg: /^Entnahme/, hint: "Tippen Sie als Menge zuerst eine falsche Zahl ein, zum Beispiel 39. Danach die richtige: 40.", go: x => lgPickDialog(x.pick) },
  { id: "note", t: "Lieferschein", d: () => `Der Lieferschein entsteht aus dem, was wirklich gepackt wurde, mit Charge und Haltbarkeitsdatum.`, cta: "Lieferschein erstellen",
    dlg: /^Lieferschein/, hint: "Nora ist schon ausgewählt. Einfach unten bestätigen.", go: x => lgDnDialog(x.pick) },
  { id: "hand", t: "Übergabe an den Fahrer", d: () => `Fahrer Sami Aydin holt die Ware ab. Ab jetzt ist klar, wer sie hat.`, cta: "An den Fahrer übergeben",
    dlg: /^Übergabe/, hint: "Der Fahrer ist schon eingetragen. Zählen Sie nach und tippen Sie 40 ein.", go: x => lgHandDialog(x.dn) },
  { id: "call", t: "Der Markt ruft an", d: () => `„Wo bleibt unsere Ware?“ Die Antwort steht fertig im Auftrag, mit Uhrzeit, Fahrer und Lieferschein.`, cta: "Antwort zeigen", go: x => showSeen("call", x) },
  { id: "deliver", t: "Zustellung mit Bruch", d: () => `Beim Auspacken ist ein Karton Ajvar kaputt. Das wird sofort festgehalten.`, cta: "Zustellung bestätigen",
    dlg: /^Zustellung/, hint: "Tragen Sie einen Namen ein, zum Beispiel „Frau Muster“, und beim Ajvar mit Charge AJ-0412 bei Bruch eine 1.", go: x => lgDelDialog(x.dn) },
  { id: "clear", t: "Abweichung klären", d: () => `Solange der Bruch offen ist, kann niemand eine falsche Rechnung schreiben.`, cta: "Abweichung klären",
    dlg: /^Abweichung/, hint: "Schreiben Sie kurz, was vereinbart wurde, zum Beispiel „Bruch telefonisch bestätigt“.", go: x => lgClearDialog(x.dn) },
  { id: "export", t: "Geprüfte Mengen", d: x => `Geliefert ${x.dn.qty_units}, angenommen ${x.dn.qty_units - x.bad}. Diese Zahlen gehen als Datei zurück ins Warenwirtschaftsprogramm, dort entsteht die Rechnung.`, cta: "Datei herunterladen", go: () => { const a = document.createElement("a"); a.href = "/api/lager/delivery-notes.csv"; a.download = ""; a.click(); setSeen("export", "da"); render(); } },
  { id: "recall", t: "Rückruf", d: () => `Der Lieferant ruft die Charge AJ-0412 zurück. Wer hat sie bekommen?`, cta: "Charge suchen", go: async () => { setSeen("recall", "da"); await recall(S.tour.batch); } },
  { id: "end", t: "Geschafft", d: () => `Von der Bestellung bis zum Rückruf, jeder Schritt mit Name und Uhrzeit. Schauen Sie sich jetzt gern frei um oder beginnen Sie von vorn.` },
];
function tourState() {
  const o = S.documents.find(b => b.type === "Auftrag" && b.customer_ref === S.tour.ref && b.status !== "storniert");
  if (!o) return { o };
  const x = lgTrace(o);
  return { o, ...x, bad: x.lines.reduce((n, l) => n + lgBad(l), 0) };
}
function tourNow() {
  const { o, pick, dn } = tourState();
  const id = !o ? "import" : !pick ? "alloc" : pick.status === "offen" ? "pick" : !dn ? "note" : !dn.handed_at ? "hand"
    : !dn.delivered_at ? (seen.call === "weiter" ? "deliver" : "call") : dn.deviation === "offen" ? "clear" : seen.export !== "weiter" ? "export" : seen.recall !== "weiter" ? "recall" : "end";
  return TOUR.find(x => x.id === id);
}
function showSeen(id, x) { setSeen(id, "da"); lgSel = x.o.id; render(); $(".answer")?.scrollIntoView({ block: "center" }); }
const AFTER = {
  call: "Diese Antwort kann jeder im Büro sofort geben, ohne im Lager nachzufragen.",
  export: "Die Datei liegt jetzt in Ihren Downloads. Darin steht zu jedem Artikel, was geliefert und was angenommen wurde.",
  recall: "Drei Märkte, mit Lieferschein, Datum und Menge. Aus der Liste lässt sich jeder Markt sofort anrufen.",
};
function drawTour() {
  const el = $("#tour"); if (!el || !LG) return;
  const s = tourNow(), i = TOUR.indexOf(s), n = TOUR.length - 1, done = s.id === "end", da = seen[s.id] === "da";
  const html = `<div class="tour-txt"><span class="tour-no">${done ? "Rundgang beendet" : `Rundgang · Schritt ${i + 1} von ${n}`}</span><b>${esc(s.t)}</b><p>${esc(da ? AFTER[s.id] : s.d(tourState()))}</p></div>
  <div class="tour-btns"><button class="linkbtn" type="button" data-tour="restart">Von vorn</button>${done ? `<button class="btn" type="button" data-logout>Demo beenden</button>` : da ? `<button class="btn primary" type="button" data-tour="next">Weiter</button>` : `<button class="btn primary" type="button" data-tour="go">${esc(s.cta)}</button>`}</div>
  <div class="tour-bar" aria-hidden="true"><i style="width:${Math.round(i / n * 100)}%"></i></div>`;
  if (el.dataset.html === html) return;
  el.dataset.html = html; el.innerHTML = html;
}
async function tourAct(what, btn) {
  if (what === "restart") {
    modal(`<header><div><h2>Von vorn beginnen?</h2></div></header><div class="body"><p style="margin:0">Ihre bisherigen Eingaben in der Demo werden gelöscht. Danach steht alles wieder am Anfang.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="tourReset">Von vorn beginnen</button></footer>`);
    $("#tourReset").addEventListener("click", async ev => {
      ev.target.disabled = true;
      try { await api("POST", "/api/demo-visit/restart"); location.href = "/#lager"; location.reload(); } catch (e) { closeModal(); toast(e.message); }
    });
    return;
  }
  const s = tourNow();
  if (what === "next") { setSeen(s.id, "weiter"); render(); window.scrollTo(0, 0); return; }
  btn.disabled = true;
  try {
    if (cur !== "lager") { cur = "lager"; history.replaceState(null, "", "#lager"); }
    await fetchLager();
    const x = tourState(); lgQ = ""; if (x.o) lgSel = x.o.id;
    render();
    if (tourNow() === s) await s.go(x); // in einem zweiten Fenster kann der Schritt schon erledigt sein
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; }
}

/* ---------- Laden ---------- */
async function refreshMe() { ME = await api("GET", "/api/me"); }
async function refresh(silent) {
  try {
    S = await api("GET", "/api/state");
    if (cur === "lager" || isGuest() || (cur === "belege" && LG)) await fetchLager();
    if (cur === "regal") await REGAL.load(); else REGAL.reset();
    render();
  } catch (e) {
    if (e.data?.noCompany) { S = null; noCompany(); return; }
    if (!silent && e.status !== 401) toast(e.message);
  }
}
async function run(fn, okMsg, close) {
  if (busy) return; busy = true;
  try { await fn(); if (close) closeModal(); if (okMsg) toast(okMsg); }
  catch (e) { toast(e.message); }
  finally { busy = false; await refresh(); }
}
async function act(a, id) {
  if (busy) return; busy = true;
  try { const r = await api("POST", `/api/documents/${id}/action`, { action: a }); toast(r.message); }
  catch (e) { toast(e.message); }
  finally { busy = false; await refresh(); }
}

/* ---------- Anmeldung ---------- */
function authBox(inner) {
  closeModal();
  S = null;
  $("#root").innerHTML = `<div class="auth"><div class="box"><div class="brand"><div class="logo">C</div><div><b>Company OS</b><small>Kunden, Angebote, Rechnungen</small></div></div>${inner}</div></div>`;
}
function showLogin(msg) {
  if (isGuest()) { ME = null; return authBox(`<h1>Demo beendet</h1><p class="sub">Vielen Dank fürs Ausprobieren. Über denselben Link können Sie die Demo jederzeit neu starten, solange er freigeschaltet ist.</p>`); }
  ME = null;
  authBox(`<h1>Anmelden</h1><p class="sub">Mit den Zugangsdaten, die du bekommen hast</p>
  <form id="loginForm" novalidate><p class="err" id="l-err" ${msg ? "" : "hidden"}>${esc(msg || "")}</p>
  <label class="fld">E-Mail<input id="l-email" type="email" autocomplete="username" required></label>
  <label class="fld">Passwort<input id="l-pw" type="password" autocomplete="current-password" required></label>
  <label class="fld" id="l-totpWrap" hidden>Code aus der Authenticator-App<input id="l-totp" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
  <button class="btn primary" type="submit">Anmelden</button></form>
  <p class="foot">Passwort vergessen? Der Inhaber deiner Firma kann dir unter „Team & Zugänge“ ein neues geben.</p>`);
  $("#l-email").focus();
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = e.target.querySelector("button"); btn.disabled = true;
    try {
      const r = await api("POST", "/api/auth/login", { email: $("#l-email").value, password: $("#l-pw").value, totp: $("#l-totp").value || undefined });
      if (r.needTotp) { $("#l-totpWrap").hidden = false; $("#l-totp").focus(); $("#l-err").hidden = true; btn.disabled = false; return; }
      await start();
    } catch (err) { showErr("#l-err", err.message); if (err.data?.needTotp) { $("#l-totp").value = ""; $("#l-totp").focus(); } btn.disabled = false; }
  });
}
function showPasswordChange() {
  authBox(`<h1>Eigenes Passwort festlegen</h1><p class="sub">Du hast dich mit einem Startpasswort angemeldet. Wähle jetzt ein eigenes: mindestens 10 Zeichen, mit Buchstaben und Ziffern.</p>
  <form id="pwForm" novalidate><p class="err" id="p-err" hidden></p>
  <label class="fld">Startpasswort<input id="p-cur" type="password" autocomplete="current-password"></label>
  <label class="fld">Neues Passwort<input id="p-new" type="password" autocomplete="new-password"></label>
  <label class="fld">Neues Passwort wiederholen<input id="p-new2" type="password" autocomplete="new-password"></label>
  <button class="btn primary" type="submit">Speichern und weiter</button></form><p class="foot"><button class="linkbtn" type="button" data-logout>Abmelden</button></p>`);
  $("#p-cur").focus();
  $("#pwForm").addEventListener("submit", async e => {
    e.preventDefault();
    if ($("#p-new").value !== $("#p-new2").value) return showErr("#p-err", "Die beiden neuen Passwörter stimmen nicht überein.");
    const btn = e.target.querySelector("button"); btn.disabled = true;
    try { await api("POST", "/api/me/password", { current: $("#p-cur").value, next: $("#p-new").value }); await start(); }
    catch (err) { showErr("#p-err", err.message); btn.disabled = false; }
  });
}
function noCompany() {
  if (ME.user.isAdmin) {
    authBox(`<h1>Willkommen, ${esc(ME.user.name || "")}</h1><p class="sub">Du bist Administrator. Lege eine Firma mit Inhaber-Zugang an oder öffne die Beispielfirma.</p>
    <div style="display:flex;flex-direction:column;gap:8px"><button class="btn primary" type="button" id="adm-new">Firma mit Inhaber anlegen</button><button class="btn" type="button" id="musterlauf">Musterlauf Oliven anlegen</button><button class="btn" type="button" data-demo>Beispielfirma öffnen</button>${ME.companies.length ? `<select id="coSwitch" class="btn"><option value="">Firma öffnen …</option>${ME.companies.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select>` : ""}<button class="linkbtn" type="button" data-logout>Abmelden</button></div>`);
    $("#adm-new").addEventListener("click", () => addCompanyDialog(PRESET_FALLBACK));
    return;
  }
  authBox(`<h1>Kein Firmenzugang</h1><p class="sub">Dein Zugang ist gerade keiner Firma zugeordnet. Bitte den Inhaber oder Administrator fragen.</p><button class="btn" type="button" data-demo>Beispielfirma ansehen</button> <button class="linkbtn" type="button" data-logout>Abmelden</button>`);
}
// Branchen für den Admin-Dialog, bevor eine Firma geladen ist (wird vom Server bei /api/state mitgeliefert).
const PRESET_FALLBACK = { handwerk: { label: "Handwerk & Montage" }, gebaeude: { label: "Gebäudeservice" }, handel: { label: "Handel & Großhandel" }, logistik: { label: "Transport & Logistik" }, beratung: { label: "Beratung & Dienstleistung" }, lebensmittel: { label: "Lebensmittel-Import & Großhandel" }, bau: { label: "Bau & Renovierung" }, kfz: { label: "Kfz & Werkstatt" }, gastro: { label: "Gastronomie & Catering" }, gesundheit: { label: "Gesundheit & Pflege" }, beauty: { label: "Friseur & Kosmetik" }, immobilien: { label: "Immobilien & Verwaltung" }, it: { label: "IT & Software" }, sonstige: { label: "Sonstige" } };

async function start() {
  try { await refreshMe(); }
  catch (e) { if (e.status === 401) return showLogin(); if (e.data?.mustChangePw) return; return showLogin(e.message); }
  if (ME.user.mustChangePw) return showPasswordChange();
  $("#root").innerHTML = "";
  if (!ME.companyId) { noCompany(); return; }
  await refresh();
  if (isGuest() && S) try { seen = JSON.parse(sessionStorage.getItem(seenKey())) || {}; } catch (_) {}
  route();
}

/* ---------- Kleinteile ---------- */
let modalFrom = null; // Element, das den Dialog geöffnet hat
function modal(html, wide) {
  if (!modalOpen()) modalFrom = document.activeElement;
  $("#toastRoot").innerHTML = ""; // alte Meldung soll keine Knöpfe verdecken
  $("#modalRoot").innerHTML = `<div class="modal-bg" data-bg><div class="modal${wide ? " wide" : ""}" role="dialog" aria-modal="true">${html}</div></div>`;
  $("#modalRoot [data-bg]").addEventListener("click", e => { if (e.target.hasAttribute("data-bg")) closeModal(); });
  $("#modalRoot").querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", closeModal));
  const h = $("#modalRoot h2"); if (h) { h.id = "modalTitle"; $("#modalRoot .modal").setAttribute("aria-labelledby", "modalTitle"); }
  const hint = isGuest() && S && LG && tourNow().dlg?.test(h?.textContent) && tourNow().hint;
  if (hint) $("#modalRoot .body").insertAdjacentHTML("afterbegin", `<p class="tour-hint">${esc(hint)}</p>`);
  const f = $("#modalRoot .body input:not([type=checkbox]), #modalRoot .body select") || $("#modalRoot .modal button"); f && f.focus();
}
function closeModal() { $("#modalRoot").innerHTML = ""; if (modalFrom?.isConnected) modalFrom.focus({ preventScroll: true }); modalFrom = null; if (MUSTER_PENDING) { const id = MUSTER_PENDING; MUSTER_PENDING = null; switchCompany(id).then(() => { location.hash = "#lager"; }); } }
const modalOpen = () => !!$("#modalRoot").innerHTML;
function toast(msg) { const r = $("#toastRoot"); r.innerHTML = `<div class="toast" role="status">${esc(msg)}</div>`; clearTimeout(toast.t); toast.t = setTimeout(() => r.innerHTML = "", 4200); }
function showErr(sel, msg) { const e = $(sel); if (e) { e.textContent = msg; e.hidden = false; } }
function copyText(t) {
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Kopiert.")).catch(() => toast("Kopieren ging nicht. Bitte von Hand markieren."));
}

/* ---------- Ereignisse ---------- */
document.addEventListener("click", async e => {
  const t = e.target;
  const b = t.closest("[data-act]"); if (b) { b.disabled = true; act(b.dataset.act, b.dataset.id); return; }
  const st = t.closest("[data-stage]"); if (st) { filt.stage = st.dataset.stage; render(); return; }
  const dt = t.closest("[data-doc]"); if (dt) { filt.doc = dt.dataset.doc; render(); return; }
  const nw = t.closest("[data-new]"); if (nw) { ({ kunde: customerForm, angebot: offerForm, auftrag: orderForm, import: importForm })[nw.dataset.new](); return; }
  const tr = t.closest("[data-cust]"); if (tr) { showCustomer(cust(tr.dataset.cust)); return; }
  const ml = t.closest("[data-mail]"); if (ml) { showMail(S.outbox.find(o => o.id === ml.dataset.mail)); return; }
  if (cur === "ki" && !modalOpen() && await kiClick(t)) return;
  const kc = t.closest("[data-kicust]"); if (kc) { kiOpen(kc.dataset.kicust); return; }
  const kl = t.closest("[data-kilive]"); if (kl) { kiLiveDialog(ADMIN.find(x => x.id === kl.dataset.kilive)); return; }
  if (t.closest("[data-wizard]")) { openWizard(); return; }
  if (t.closest("[data-erase]")) { eraseDialog(); return; }
  if (t.closest("[data-logout]")) { try { await api("POST", "/api/auth/logout"); } catch (_) {} showLogin(); return; }
  const to = t.closest("[data-tour]"); if (to) { tourAct(to.dataset.tour, to); return; }
  if (t.closest("[data-demo]")) {
    const preset = S?.company?.preset || "handwerk";
    toast("Beispielfirma wird erzeugt …");
    try { await api("POST", "/api/demo", { preset }); await refreshMe(); $("#root").innerHTML = ""; await refresh(); location.hash = "#cockpit"; toast("Beispielfirma ist geöffnet. Alle Daten darin sind erfunden."); }
    catch (err) { toast(err.message); }
    return;
  }
  // Lager & Versand
  const lgo = t.closest("[data-lgo]"); if (lgo && !t.closest("a,button")) { lgSel = lgo.dataset.lgo; render(); window.scrollTo(0, 0); return; }
  if (t.closest("[data-lgclose]")) { lgSel = null; lgQ = ""; render(); return; }
  const rok = t.closest("[data-reok]"); if (rok) { reorderDialog(S.reorders.find(r => r.id === rok.dataset.reok)); return; }
  const rno = t.closest("[data-reno]"); if (rno) { rno.disabled = true; try { toast((await api("POST", `/api/lager/reorders/${rno.dataset.reno}/reject`)).message); } catch (err) { toast(err.message); } await refresh(); return; }
  const rul = t.closest("[data-rule]"); if (rul) { reorderRuleDialog(rul.dataset.rule); return; }
  if (t.closest("[data-expgo]")) { expJump = true; location.hash = "#lager"; return; }
  if (t.closest("[data-expdays]")) { expDaysDialog(); return; }
  const xo = t.closest("[data-expoff]"); if (xo) { expWriteOffDialog(S.expiring[+xo.dataset.expoff]); return; }
  const xs = t.closest("[data-expseen]"); if (xs) { xs.disabled = true; try { toast((await api("POST", "/api/lager/expiry/seen", expKey(S.expiring[+xs.dataset.expseen]))).message); } catch (err) { toast(err.message); } await refresh(); return; }
  const pt = t.closest("[data-potext]"); if (pt) { poTextDialog(LG.purchaseOrders.find(p => p.id === pt.dataset.potext)); return; }
  const pc = t.closest("[data-pocancel]"); if (pc) {
    const po = LG.purchaseOrders.find(p => p.id === pc.dataset.pocancel);
    lgDialog(`${esc(po.no)} stornieren?`, `Bestellung bei ${esc(po.supplier)}`, `<p class="full" style="margin:0 0 10px">Die Ware wird dann nicht mehr erwartet. Der Lieferant erfährt davon nichts, sag ihm bitte selbst Bescheid.</p>`, () => api("POST", `/api/lager/purchase-orders/${po.id}/cancel`), "Bestellung stornieren");
    return;
  }
  const lgx = t.closest("[data-lg]"); if (lgx) { lgMasterDialog(lgx.dataset.lg); return; }
  const lr = t.closest("[data-lgrec]"); if (lr) { lgReceiveDialog(LG.purchaseOrders.find(p => p.id === lr.dataset.lgrec)); return; }
  const la = t.closest("[data-lgalloc]"); if (la) { lgAllocDialog(S.documents.find(d => d.id === la.dataset.lgalloc)); return; }
  const lre = t.closest("[data-lgre]"); if (lre) { lre.disabled = true; try { toast((await api("POST", `/api/lager/orders/${lre.dataset.lgre}/allocate`, {})).message); } catch (err) { toast(err.message); } await refresh(); return; }
  const lp = t.closest("[data-lgpick]"); if (lp) { lgPickDialog(LG.picks.find(p => p.id === lp.dataset.lgpick)); return; }
  const ld = t.closest("[data-lgdn]"); if (ld) { lgDnDialog(LG.picks.find(p => p.id === ld.dataset.lgdn)); return; }
  const lh = t.closest("[data-lgho]"); if (lh) { lgHandDialog(LG.deliveryNotes.find(d => d.id === lh.dataset.lgho)); return; }
  const lz = t.closest("[data-lgdel]"); if (lz) { lgDelDialog(LG.deliveryNotes.find(d => d.id === lz.dataset.lgdel)); return; }
  const lc = t.closest("[data-lgclear]"); if (lc) { lgClearDialog(LG.deliveryNotes.find(d => d.id === lc.dataset.lgclear)); return; }
  const rc = t.closest("[data-recall]"); if (rc) { recall(rc.dataset.recall); return; }
  const shp = t.closest("[data-ship]"); if (shp) { lgSel = shp.dataset.ship; lgQ = ""; location.hash = "#lager"; return; }
  if (t.id === "musterlauf") { musterDialog(); return; }
  if (t.closest("#cb-add,#cb-sug,#cb-save,[data-cbdel],[data-cbtake],[data-cbdrop]")) { cbClick(t); return; }
  const cp = t.closest("[data-copy]"); if (cp) { copyText($("#" + cp.dataset.copy).value); return; }
  // Team
  const ur = t.closest("[data-ureset]"); if (ur) {
    const u = TEAM.find(x => x.id === ur.dataset.ureset);
    modal(`<header><div><h2>Neues Startpasswort für ${esc(u.name)}?</h2></div></header><div class="body"><p style="margin:0">Das bisherige Passwort und die Zwei-Faktor-Anmeldung werden ungültig. ${esc(u.name)} wird überall abgemeldet.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="doReset">Neues Passwort erzeugen</button></footer>`);
    $("#doReset").addEventListener("click", async () => { try { const r = await api("POST", `/api/users/${u.id}/reset`); credentialsModal("Neues Startpasswort", u.email, r.tempPassword); loadTeam(); } catch (err) { toast(err.message); } });
    return;
  }
  const uro = t.closest("[data-urole]"); if (uro) { try { await api("PUT", `/api/users/${uro.dataset.urole}`, { role: uro.dataset.to }); toast("Rolle geändert."); loadTeam(); } catch (err) { toast(err.message); } return; }
  const urm = t.closest("[data-uremove]"); if (urm) {
    const u = TEAM.find(x => x.id === urm.dataset.uremove);
    modal(`<header><div><h2>Zugang von ${esc(u.name)} entfernen?</h2></div></header><div class="body"><p style="margin:0">${esc(u.name)} kann sich danach nicht mehr bei ${esc(S.company.name)} anmelden. Bisherige Einträge bleiben erhalten.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="doRemove">Entfernen</button></footer>`);
    $("#doRemove").addEventListener("click", async () => { try { await api("DELETE", `/api/users/${u.id}`); closeModal(); toast("Zugang entfernt."); loadTeam(); } catch (err) { toast(err.message); } });
    return;
  }
  if (t.id === "addUser") { addUserDialog(); return; }
  // Kundenportal
  if (t.id === "addPortal") { portalUserDialog(); return; }
  if (t.id === "portalOn") { portalSwitch(true); return; }
  if (t.id === "portalOff") {
    modal(`<header><div><h2>Kundenportal ausschalten?</h2></div></header><div class="body"><p style="margin:0">Alle Kunden werden abgemeldet und kommen nicht mehr hinein. Die Zugänge bleiben gespeichert.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="doOff">Ausschalten</button></footer>`);
    $("#doOff").addEventListener("click", () => portalSwitch(false)); return;
  }
  const pr = t.closest("[data-portalreset]"); if (pr) {
    const u = PORTAL.users.find(x => x.id === pr.dataset.portalreset);
    modal(`<header><div><h2>Neues Startpasswort für ${esc(u.name)}?</h2></div></header><div class="body"><p style="margin:0">Das bisherige Passwort wird ungültig. ${esc(u.name)} wird im Kundenportal abgemeldet.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="doReset">Neues Passwort erzeugen</button></footer>`);
    $("#doReset").addEventListener("click", async () => { try { const r = await api("POST", `/api/portal/users/${u.id}/reset`); credentialsModal("Neues Startpasswort", r.email, r.tempPassword, "", location.origin + PORTAL.path); loadPortal(); } catch (err) { toast(err.message); } });
    return;
  }
  const px = t.closest("[data-portalremove]"); if (px) {
    const u = PORTAL.users.find(x => x.id === px.dataset.portalremove);
    modal(`<header><div><h2>Zugang von ${esc(u.name)} entfernen?</h2></div></header><div class="body"><p style="margin:0">${esc(u.name)} kann die Lieferungen von ${esc(u.customer)} danach nicht mehr ansehen.</p></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="doRemove">Entfernen</button></footer>`);
    $("#doRemove").addEventListener("click", async () => { try { await api("DELETE", `/api/portal/users/${u.id}`); closeModal(); toast("Zugang entfernt."); loadPortal(); } catch (err) { toast(err.message); } });
    return;
  }
  // Einstellungen
  if (t.id === "svcAdd") { const l = $("#svcList"); l.insertAdjacentHTML("beforeend", svcRow({ name: "", price: 0, unit: "Pauschal" }, l.children.length)); l.lastElementChild.querySelector("input").focus(); return; }
  if (t.id === "saveSvc") { run(() => api("PUT", "/api/services", { services: readSvcRows() }), "Preisliste gespeichert."); return; }
  const iv = t.closest("[data-inv]"); if (iv) { invoiceDialog(S.documents.find(d => d.id === iv.dataset.inv)); return; }
  const du = t.closest("[data-dun]"); if (du) { dunDialog(S.documents.find(d => d.id === du.dataset.dun)); return; }
  if (t.id === "saveBilling") {
    const f = Object.fromEntries(["pay_days", "dun_days1", "dun_days2", "dun_days3", "dun_fee2", "dun_fee3", "dun_interest"].map(k => [k, $("#b-" + k).value]));
    try { toast((await api("PUT", "/api/billing", f)).message); await refresh(); } catch (err) { showErr("#bl-err", err.message); }
    return;
  }
  if (t.id === "saveCompany") { try { await api("PUT", "/api/company", companyPayload()); toast("Firmendaten gespeichert."); await refreshMe(); shell(); await refresh(); } catch (err) { showErr("#s-err", err.message); toast(err.message); } return; }
  // Konto
  if (t.id === "saveName") { try { await api("PUT", "/api/me", { name: $("#k-name").value }); await refreshMe(); shell(); render(); toast("Gespeichert."); } catch (err) { toast(err.message); } return; }
  if (t.id === "savePw") {
    if ($("#k-new").value !== $("#k-new2").value) return showErr("#k-err", "Die beiden neuen Passwörter stimmen nicht überein.");
    try { await api("POST", "/api/me/password", { current: $("#k-cur").value, next: $("#k-new").value }); toast("Passwort geändert. Andere Geräte wurden abgemeldet."); render(); } catch (err) { showErr("#k-err", err.message); }
    return;
  }
  if (t.id === "totpStart") {
    try {
      const r = await api("POST", "/api/me/totp/setup");
      $("#totpBox").innerHTML = `<ol class="note" style="padding-left:18px;margin:0 0 10px"><li>Authenticator-App öffnen und „Konto hinzufügen“ wählen</li><li>Diesen QR-Code scannen oder den Schlüssel eintippen</li><li>Den 6-stelligen Code aus der App hier eingeben</li></ol>
      <img class="qr" src="${r.qr}" alt="QR-Code für die Authenticator-App"><div class="secret">${esc(r.secret.match(/.{1,4}/g).join(" "))}</div>
      <label class="fld" style="margin-top:12px">Code aus der App<input id="totpCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button class="btn primary" type="button" id="totpEnable">Bestätigen und einschalten</button>`;
      $("#totpCode").focus();
    } catch (err) { toast(err.message); }
    return;
  }
  if (t.id === "totpEnable") { try { await api("POST", "/api/me/totp/enable", { code: $("#totpCode").value }); await refreshMe(); render(); toast("Zwei-Faktor-Anmeldung ist eingeschaltet."); } catch (err) { toast(err.message); } return; }
  if (t.id === "totpOff") { try { await api("POST", "/api/me/totp/disable", { password: $("#k-off").value }); await refreshMe(); render(); toast("Zwei-Faktor-Anmeldung ist ausgeschaltet."); } catch (err) { toast(err.message); } return; }
  // Admin
  const dl = t.closest("[data-demolink]"); if (dl) { dl.disabled = true; try { DLINK = (await api("POST", "/api/admin/demo-link", { on: dl.dataset.demolink === "on" })).link; toast(DLINK ? "Demo-Link ist eingeschaltet." : "Demo-Link ist ausgeschaltet."); } catch (err) { toast(err.message); } render(); return; }
  if (t.id === "addCompany") { addCompanyDialog(PRESETS()); return; }
  const oc = t.closest("[data-open-co]"); if (oc) { switchCompany(oc.dataset.openCo); return; }
  const dc = t.closest("[data-del-co]"); if (dc) {
    const co = ADMIN.find(x => x.id === dc.dataset.delCo);
    modal(`<header><div><h2>${esc(co.name)} löschen?</h2></div></header><div class="body"><p class="err" id="d-err" hidden></p><p style="margin:0 0 10px">Alle Kunden, Belege und Protokolle dieser Firma werden endgültig gelöscht. Firmen mit Rechnungen lassen sich wegen der Aufbewahrungspflicht nicht löschen (außer Beispielfirmen).</p><label class="fld">Zur Bestätigung den Firmennamen eintippen<input id="d-confirm" autocomplete="off"></label></div><footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn danger solid" type="button" id="doDel">Endgültig löschen</button></footer>`);
    $("#doDel").addEventListener("click", async () => { try { await api("POST", `/api/admin/companies/${co.id}/delete`, { confirm: $("#d-confirm").value }); closeModal(); toast("Firma gelöscht."); await refreshMe(); if (co.id === S?.company.id) { $("#root").innerHTML = ""; return start(); } loadAdmin(); } catch (err) { showErr("#d-err", err.message); } });
    return;
  }
});
async function switchCompany(id) {
  if (!id) return;
  try { await api("POST", "/api/session/company", { companyId: id }); await refreshMe(); $("#root").innerHTML = ""; TEAM = null; ADMIN = null; PORTAL = null; LG = null; REGAL.reset(); lgSel = null; RC = { q: "", data: null, err: "" }; await refresh(); location.hash = "#cockpit"; }
  catch (err) { toast(err.message); }
}
document.addEventListener("keydown", e => {
  const tr = e.target.closest && e.target.closest("[data-cust],[data-mail],[data-lgo],tr[data-rgopen]");
  if (tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); tr.click(); }
  if (e.key === "Escape") closeModal();
  // Tab bleibt im offenen Dialog
  if (e.key === "Tab" && modalOpen()) {
    const f = [...document.querySelectorAll("#modalRoot a[href], #modalRoot button, #modalRoot input, #modalRoot select, #modalRoot textarea")].filter(x => !x.disabled && x.offsetParent), i = f.indexOf(document.activeElement);
    if (f.length && (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1))) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
  }
});
document.addEventListener("submit", e => { if (e.target.id === "rcForm") { e.preventDefault(); recall($("#rcq").value); } });
document.addEventListener("input", e => { if (cur === "ki") kiInput(e.target); if (e.target.id === "rcq") RC.q = e.target.value; if (e.target.id === "q") { filt.q = e.target.value; render(); } if (e.target.id === "lq") { lgQ = e.target.value; lgSel = null; render(); } if (e.target.id === "dq") { filt.dq = e.target.value; render(); } });
document.addEventListener("change", async e => {
  if (cur === "ki") kiChange(e.target);
  if (e.target.dataset.flow) {
    const id = +e.target.dataset.flow, on = e.target.checked;
    run(() => api("PUT", `/api/flows/${id}`, { enabled: on }), on ? "Eingeschaltet." : "Ausgeschaltet.");
  }
  if (e.target.id === "dsSel") { dsSel = e.target.value; dsMsg = ""; render(); }
  if (e.target.id === "coSwitch") switchCompany(e.target.value);
});
// Website-Formular in der Vorschau meldet neue Anfrage
window.addEventListener("message", e => { if (e.origin === location.origin && e.data && e.data.cos === "lead") { refresh(); toast("Neue Anfrage über die Website ist eingegangen."); } });
// Regelmäßig neu laden: Änderungen anderer Nutzer und Ergebnisse der Automatik
setInterval(() => { if (S && !modalOpen() && !busy && document.visibilityState === "visible" && !["einstellungen", "konto"].includes(cur)) refresh(true); }, 20000);
document.addEventListener("visibilitychange", () => { if (S && document.visibilityState === "visible" && !modalOpen()) refresh(true); });

const REGAL = window.CosRegal({ $, esc, eur2, api, modal, closeModal, toast, showErr, dialog: lgDialog, refresh, render, state: () => S, isOwner });
start();
})();
