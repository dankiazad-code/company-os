(function () {
"use strict";
/* Kundenportal: Kunden sehen hier nur ihre eigenen Lieferungen. Alle Prüfungen macht der Server. */
const BASE = "/portal/" + location.pathname.split("/")[2];
const $ = s => document.querySelector(s);
const root = $("#root");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const TZ = "Europe/Berlin";
const fmtD = d => new Date(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ });
const fmtT = d => new Date(d).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const units = (unit, n) => `${(+n).toLocaleString("de-DE")} ${unit === "Karton" && +n !== 1 ? "Kartons" : unit}`;
const ware = s => { const i = s.indexOf(" · "); return i > 0 ? s.slice(i + 3) : s; };  // Artikelnummer steht in der Einzelansicht
const STATUS = { bestellt: ["Bestellung eingegangen", ""], vorbereitung: ["In Vorbereitung", ""], gepackt: ["Gepackt", ""], unterwegs: ["Unterwegs", "blue"], zugestellt: ["Zugestellt", "green"], storniert: ["Storniert", "crit"] };
const pill = s => `<span class="pill ${STATUS[s][1]}">${STATUS[s][0]}</span>`;

let ME = null, list = [], more = false, seq = 0;
const filt = { q: "", open: false };

async function api(method, path, body) {
  let r;
  try {
    r = await fetch(BASE + "/api" + path, { method, credentials: "same-origin", headers: { "X-COS": "1", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (_) { throw new Error("Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung."); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  const e = new Error(data.error || "Da ist etwas schiefgelaufen. Bitte versuchen Sie es erneut.");
  e.status = r.status;
  if (r.status === 401 && path !== "/login") { ME.user = null; showLogin("Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an."); }
  throw e;
}

/* ---------- Anmeldung ---------- */
function box(inner) {
  root.innerHTML = `<main class="auth"><div class="box"><div class="brand"><div class="logo">${esc((ME.company.name.trim()[0] || "K").toUpperCase())}</div><div><b>${esc(ME.company.name)}</b><small>Kundenportal</small></div></div>${inner}</div></main>`;
}
function onSubmit(fn) {
  $("#f").addEventListener("submit", async ev => {
    ev.preventDefault();
    const b = $("#f button"), err = $("#err");
    b.disabled = true; err.hidden = true;
    try { await fn(); } catch (e) { if (err.isConnected) { err.textContent = e.message; err.hidden = false; b.disabled = false; } }
  });
}
function showLogin(msg) {
  document.title = "Anmelden · " + ME.company.name;
  box(`<h1>Lieferungen verfolgen</h1><p class="sub">Melden Sie sich mit Ihren Zugangsdaten an.</p>
  <form id="f" novalidate><p class="err" id="err" role="alert" ${msg ? "" : "hidden"}>${esc(msg)}</p>
  <label class="fld">E-Mail<input id="email" type="email" autocomplete="username" required></label>
  <label class="fld">Passwort<input id="pw" type="password" autocomplete="current-password" required></label>
  <button class="btn primary" type="submit">Anmelden</button></form>
  <p class="foot">Passwort vergessen? ${esc(ME.company.name)} gibt Ihnen ein neues.</p>`);
  $("#email").focus();
  onSubmit(async () => { await api("POST", "/login", { email: $("#email").value, password: $("#pw").value }); await start(); });
}
function showPassword(first) {
  document.title = "Passwort · " + ME.company.name;
  box(`<h1>${first ? "Eigenes Passwort festlegen" : "Passwort ändern"}</h1><p class="sub">Mindestens 10 Zeichen, mit Buchstaben und Ziffern.</p>
  <form id="f" novalidate><p class="err" id="err" role="alert" hidden></p><input type="email" autocomplete="username" value="${esc(ME.user.email)}" hidden>
  <label class="fld">${first ? "Startpasswort" : "Aktuelles Passwort"}<input id="cur" type="password" autocomplete="current-password"></label>
  <label class="fld">Neues Passwort<input id="n1" type="password" autocomplete="new-password"></label>
  <label class="fld">Neues Passwort wiederholen<input id="n2" type="password" autocomplete="new-password"></label>
  <button class="btn primary" type="submit">Speichern</button></form>
  <p class="foot"><button class="linkbtn" type="button" id="${first ? "logout" : "cancel"}">${first ? "Abmelden" : "Abbrechen"}</button></p>`);
  $("#cur").focus();
  onSubmit(async () => {
    if ($("#n1").value !== $("#n2").value) throw new Error("Die beiden neuen Passwörter stimmen nicht überein.");
    await api("POST", "/password", { current: $("#cur").value, next: $("#n1").value });
    await start();
  });
}

/* ---------- Übersicht ---------- */
function frame(inner) {
  const c = ME.company, u = ME.user, tel = c.phone.replace(/[^\d+]/g, "");
  const ways = [tel && `Telefon <a href="tel:${esc(tel)}">${esc(c.phone)}</a>`, c.email && `E-Mail <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`].filter(Boolean).join(", ");
  root.innerHTML = `<header class="p-top"><div><div class="grow"><b>${esc(c.name)}</b><small>${esc(u.customer)}, Kundennummer ${esc(u.customerNo)}</small></div>
    <button class="linkbtn" type="button" id="changePw">Passwort ändern</button><button class="linkbtn" type="button" id="logout">Abmelden</button></div></header>
  <main class="p-main">${c.demo ? `<p class="p-note">Musterfirma mit erfundenen Daten.</p>` : ""}<div id="page">${inner}</div>${ways ? `<p class="p-help">Fragen zu einer Lieferung? ${ways}</p>` : ""}</main>`;
}
const when = d => d.status === "zugestellt" ? `am ${fmtD(d.delivered_at)}` : d.status === "unterwegs" ? `seit ${fmtD(d.handed_at)}, ${fmtT(d.handed_at)} Uhr` : `bestellt am ${fmtD(d.date)}`;
const title = d => d.customer_ref ? `Bestellung ${d.customer_ref}` : `Auftrag ${d.no}`;
function drawList() {
  const rows = list.map(d => {
    const w = d.items.slice(0, 3).map(i => `${units(i.unit, i.qty)} ${ware(i.service)}`).join(", ") + (d.items.length > 3 ? ` und ${d.items.length - 3} weitere Artikel` : "");
    return `<li><a href="#${d.id}"><b>${esc(title(d))}</b><span class="tags">${d.deviation === "offen" ? `<span class="pill warn">Abweichung wird geklärt</span> ` : ""}${pill(d.status)}</span><span class="ware">${esc(w)}</span><span class="when num">${when(d)}</span></a></li>`;
  }).join("");
  $("#list").innerHTML = (rows ? `<ul class="p-list">${rows}</ul>` : `<div class="empty">${filt.q ? "Keine Lieferung gefunden. Bitte prüfen Sie die Nummer." : filt.open ? "Zurzeit ist keine Lieferung offen." : "Hier erscheinen Ihre Lieferungen, sobald eine Bestellung eingegangen ist."}</div>`)
    + (more ? `<button class="btn p-more" type="button" id="more">Weitere anzeigen</button>` : "");
}
async function loadList(append) {
  const my = ++seq;
  const r = await api("GET", `/deliveries?q=${encodeURIComponent(filt.q)}&open=${filt.open ? 1 : 0}&offset=${append ? list.length : 0}`);
  if (my !== seq || !$("#list")) return;
  list = append ? list.concat(r.deliveries) : r.deliveries; more = r.more;
  drawList();
}
async function showList() {
  document.title = "Lieferungen · " + ME.company.name;
  const tab = (v, t) => `<button type="button" data-open="${v}" class="${filt.open === !!v ? "on" : ""}" aria-pressed="${filt.open === !!v}">${t}</button>`;
  frame(`<h1>Ihre Lieferungen</h1><div class="toolbar"><input type="search" id="q" placeholder="Bestellnummer, Lieferschein oder Artikel" aria-label="Lieferungen suchen" value="${esc(filt.q)}"><div class="tabs">${tab(0, "Alle")}${tab(1, "Noch offen")}</div></div><div id="list" aria-live="polite"><div class="muted">Wird geladen …</div></div>`);
  await loadList();
}

/* ---------- Eine Lieferung ---------- */
function detail(d) {
  const steps = [["Bestellung eingegangen", d.date, 1], ["In Vorbereitung", d.prepared_at], ["Gepackt", d.picked_at], ["Unterwegs", d.handed_at], ["Zugestellt", d.delivered_at]];
  const time = (t, dayOnly) => t ? `<time datetime="${new Date(t).toISOString()}">${fmtD(t)}${dayOnly ? "" : `, ${fmtT(t)}`}</time>` : "";
  const item = i => {
    const q = units(i.unit, i.qty) + (i.per_unit > 1 ? ` (${(i.qty * i.per_unit).toLocaleString("de-DE")} ${i.base_unit})` : "");
    const lots = i.lots.filter(l => l.batch || l.best_before).map(l => (i.lots.length > 1 ? units(i.unit, l.qty) + ": " : "")
      + [l.batch && `Charge ${l.batch}`, l.best_before && `mindestens haltbar bis ${fmtD(l.best_before)}`].filter(Boolean).join(", "));
    const bad = [i.damaged && `${units(i.unit, i.damaged)} beschädigt`, i.missing && `${units(i.unit, i.missing)} ${+i.missing === 1 ? "fehlt" : "fehlen"}`].filter(Boolean).join(", ");
    return `<li><b>${esc(i.service)}</b><span class="q">${esc(q)}</span>${lots.map(l => `<small>${esc(l)}</small>`).join("")}${bad ? `<small class="bad">${esc(bad)}</small>` : ""}</li>`;
  };
  const facts = [["Auftragsnummer", d.no], ["Lieferschein", d.delivery_note], ["Packstücke", d.packages], ["Spedition", d.carrier], ["Lieferanschrift", d.ship_to], ["Hinweis", d.ship_hint], ["Angenommen von", d.received_by]].filter(f => f[1]);
  return `<a class="p-back" href="#">← Alle Lieferungen</a><div class="p-head"><h1>${esc(title(d))}</h1>${pill(d.status)}</div><p class="p-sub">Bestellt am ${fmtD(d.date)}</p>
  ${d.deviation ? `<p class="p-note">${d.deviation === "offen" ? "Bei der Annahme wurde eine Abweichung gemeldet. Sie wird gerade geklärt." : "Die Abweichung bei der Annahme ist geklärt."}</p>` : ""}
  ${d.status === "storniert" ? `<p class="p-note">Dieser Auftrag wurde storniert. Es wird nichts geliefert.</p>` : `<ol class="p-steps">${steps.map(([t, at, day]) => `<li class="${at ? "done" : ""}"><b>${t}${at ? "" : `<span class="sr"> (noch nicht)</span>`}</b>${time(at, day)}</li>`).join("")}</ol>`}
  <section class="p-sec"><h2>Ware</h2><ul class="p-items">${d.items.map(item).join("")}</ul></section>
  <section class="p-sec"><h2>Angaben zur Lieferung</h2><dl class="p-facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl></section>
  ${d.delivery_note ? `<a class="btn" href="${BASE}/lieferschein/${d.id}">Lieferschein öffnen</a>` : ""}`;
}
async function showDetail(id, silent) {
  if (!silent) frame(`<div class="muted">Wird geladen …</div>`);
  let html, t = "Lieferung";
  try { const d = await api("GET", "/deliveries/" + encodeURIComponent(id)); html = detail(d); t = title(d); }
  catch (e) { if (silent || e.status === 401) return; html = `<a class="p-back" href="#">← Alle Lieferungen</a><div class="empty">${esc(e.message)}</div>`; }
  if (location.hash.slice(1) !== id || !$("#page")) return;
  if (silent && $("#page").innerHTML === html) return;
  document.title = `${t} · ${ME.company.name}`;
  $("#page").innerHTML = html;
}

/* ---------- Ablauf ---------- */
function fail(e) { if (e.status !== 401 && $("#list")) $("#list").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
function route() {
  if (!ME || !ME.user || ME.user.mustChangePw) return;
  const id = location.hash.slice(1);
  if (id) showDetail(id); else showList().catch(fail);
  window.scrollTo(0, 0);
}
async function start() {
  ME = await api("GET", "/me");
  if (!ME.user) return showLogin();
  if (ME.user.mustChangePw) return showPassword(true);
  route();
}
window.addEventListener("hashchange", route);
document.addEventListener("click", async e => {
  const t = e.target;
  if (t.id === "logout") { try { await api("POST", "/logout"); } catch (_) {} ME.user = null; list = []; filt.q = ""; filt.open = false; history.replaceState(null, "", BASE); showLogin(); }
  if (t.id === "changePw") showPassword(false);
  if (t.id === "cancel") route();
  if (t.id === "more") { t.disabled = true; loadList(true).catch(fail); }
  if (t.dataset.open) { filt.open = t.dataset.open === "1"; document.querySelectorAll("[data-open]").forEach(b => { b.classList.toggle("on", b === t); b.setAttribute("aria-pressed", b === t); }); loadList().catch(fail); }
});
let typing;
document.addEventListener("input", e => { if (e.target.id === "q") { filt.q = e.target.value.trim(); clearTimeout(typing); typing = setTimeout(() => loadList().catch(fail), 250); } });
// Stand auffrischen, ohne die Suche oder nachgeladene Einträge zu stören
setInterval(() => {
  if (!ME?.user || ME.user.mustChangePw || document.visibilityState !== "visible" || !$("#page")) return;
  const id = location.hash.slice(1);
  if (id) showDetail(id, true); else if (list.length <= 50) loadList().catch(() => {});
}, 60000);

start().catch(e => { root.innerHTML = `<main class="auth"><div class="box"><h1>Kundenportal</h1><p class="sub">${esc(e.message)}</p></div></main>`; });
})();
