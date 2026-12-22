(function () {
"use strict";
/* Schichtplan mit Tausch, Urlaub und Krankmeldung, Schulungen.
   Gemeinsamer Baustein für das Büro (app.js) und die Handy-App: CosTeam.render(el, ctx)
   ctx: api(method, path, body), me {id,name}, role, company {id,name}, toast(text), tabs (wahlweise, z. B. ["schulung"]) */

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const at = d => new Date(d + "T12:00:00");
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const add = (d, n) => { const x = at(d); x.setDate(x.getDate() + n); return iso(x); };
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const short = d => at(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
const long = d => at(d).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
const full = d => at(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const range = (a, b) => (a === b ? full(a) : `${short(a)} bis ${full(b)}`);
const num = n => (+n).toLocaleString("de-DE");
const time = s => `${s.start}–${s.end}`;
const when = s => `${WD[at(s.day).getDay()]} ${short(s.day)}, ${time(s)} Uhr${s.area ? ", " + s.area : ""}`;
const hours = s => { const m = t => +t.slice(0, 2) * 60 + +t.slice(3); let d = m(s.end) - m(s.start); if (d <= 0) d += 1440; return (d - s.break_min) / 60; };
const pill = (t, c = "") => `<span class="team-pill ${c}">${t}</span>`;
const btn = (label, t, id = "", cls = "") => `<button type="button" class="team-btn ${cls}" data-t="${t}" data-id="${esc(id)}">${label}</button>`;
const TABS = [["plan", "Plan"], ["tausch", "Tausch"], ["frei", "Urlaub & Krank"], ["schulung", "Schulung"]];

let V = null; // aktuelle Ansicht: { el, ctx, tab, week, T (Team), C (Schulungen), open (Schulung), seq }

function css() {
  if (document.querySelector('link[href="/team.css"]')) return;
  const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/team.css"; document.head.append(l);
}
function render(el, ctx) {
  css();
  const tabs = TABS.filter(([id]) => !ctx.tabs || ctx.tabs.includes(id));
  const keep = V && V.company === ctx.company?.id && V.user === ctx.me?.id;
  V = { el, ctx, tabs, company: ctx.company?.id, user: ctx.me?.id, seq: 0,
    tab: keep && tabs.some(([id]) => id === V.tab) ? V.tab : tabs[0][0], week: keep ? V.week : null, T: keep ? V.T : null, C: keep ? V.C : null, open: null };
  el.innerHTML = `<div class="team-root"></div>`;
  V.root = el.firstChild;
  V.root.addEventListener("click", onClick);
  draw();
  return load();
}
// Von außen aufgerufen, um Änderungen anderer zu zeigen. Stört weder einen offenen Dialog noch ein laufendes Video.
function refresh() {
  if (!V || !V.root.isConnected || document.querySelector(".team-dlg[open]") || V.open) return;
  return load(true);
}
async function load(quiet) {
  const v = V, n = ++v.seq;
  try {
    if (v.tab === "schulung") { const C = await v.ctx.api("GET", "/api/team/trainings"); if (n !== v.seq) return; v.C = C; }
    else { const T = await v.ctx.api("GET", "/api/team" + (v.week ? "?week=" + v.week : "")); if (n !== v.seq) return; v.T = T; v.week = T.week; }
    v.err = null;
  } catch (e) { if (n !== v.seq) return; if (quiet) return; v.err = e.message; }
  if (v === V) draw();
}
async function act(method, path, body, b) {
  if (b) b.disabled = true;
  try { const r = await V.ctx.api(method, path, body); V.ctx.toast(r.message || "Gespeichert."); }
  catch (e) { V.ctx.toast(e.message); }
  await load();
}

const person = id => V.T.people.find(p => p.id === id);
const nameOf = (id, s) => (id === V.T.me ? "Du" : person(id)?.name || (s?.former ? s.former + " (kein Zugang mehr)" : "Ehemalige Person"));

function draw() {
  const todo = V.T?.todo || {};
  const count = { tausch: todo.swaps, frei: todo.absences };
  const data = V.tab === "schulung" ? V.C : V.T;
  const body = V.err ? `<div class="team-empty">${esc(V.err)}<br><br>${btn("Noch einmal versuchen", "retry")}</div>` : !data ? `<div class="team-empty">Wird geladen …</div>`
    : { plan: vPlan, tausch: vSwap, frei: vFree, schulung: V.open ? vCourse : vCourses }[V.tab]();
  // Tastaturfokus über das Neuzeichnen retten
  const f = V.root.contains(document.activeElement) ? document.activeElement.dataset : null, back = f && [f.t, f.id, f.who];
  V.root.innerHTML = (V.tabs.length > 1 ? `<div class="team-tabs" role="tablist">${V.tabs.map(([id, t]) => `<button type="button" role="tab" aria-selected="${id === V.tab}" data-t="tab" data-id="${id}">${t.replace("&", "&amp;")}${count[id] ? `<span class="team-count">${count[id]}</span>` : ""}</button>`).join("")}</div>` : "") + body;
  if (back) [...V.root.querySelectorAll("[data-t]")].find(b => b.dataset.t === back[0] && b.dataset.id === back[1] && b.dataset.who === back[2])?.focus({ preventScroll: true });
}

/* ---------- Schichtplan ---------- */
function shiftBox(s, showName) {
  const T = V.T, mine = s.user_id === T.me, can = T.manager || (s.day >= T.today && (mine || !s.user_id));
  const cls = `team-shift${!s.published ? " draft" : !s.user_id ? " open" : mine ? " mine" : ""}`;
  const who = showName ? `<span>${s.user_id ? esc(nameOf(s.user_id, s)) : "Offen"}</span>` : "";
  const inner = `<b>${time(s)}</b>${who}${s.area ? `<span>${esc(s.area)}</span>` : ""}${!s.published ? `<span class="team-off" style="padding:0">Entwurf</span>` : ""}${(s.warn || []).map(w => `<span class="team-warn">⚠ ${esc(w)}</span>`).join("")}`;
  return can ? `<button type="button" class="${cls}" data-t="shift" data-id="${s.id}">${inner}</button>` : `<div class="${cls}">${inner}</div>`;
}
const freeOn = (uid, d) => V.T.absences.find(a => a.user_id === uid && a.from_date <= d && a.to_date >= d && ["genehmigt", "gemeldet", "gesehen"].includes(a.status));
function vPlan() {
  const T = V.T, wide = V.root.clientWidth >= 860, drafts = T.shifts.filter(s => !s.published).length;
  const kw = (() => { const d = at(add(T.week, 3)), j = new Date(d.getFullYear(), 0, 4, 12); return 1 + Math.round(((d - j) / 864e5 - 3 + ((j.getDay() + 6) % 7)) / 7); })();
  const mine = T.mine.slice(0, 5);
  const head = `<div class="team-bar">${btn("←", "week", -7).replace("<button", '<button aria-label="Woche zurück"')}<h2>KW ${kw} · ${short(T.week)} bis ${short(add(T.week, 6))}</h2>${btn("→", "week", 7).replace("<button", '<button aria-label="Woche vor"')}${T.today < T.week || T.today > add(T.week, 6) ? btn("Heute", "week", 0) : ""}<span class="team-gap"></span>${T.manager ? `${!T.shifts.length ? btn("Vorwoche kopieren", "copy") : ""}${btn("+ Schicht", "new")}${drafts ? btn(`Plan freigeben (${drafts})`, "publish", "", "team-main") : ""}` : ""}</div>`;
  return `${mine.length || !T.manager ? `<section class="team-card"><h2>Deine nächsten Schichten</h2>${mine.length ? `<ul class="team-list" style="margin-top:8px">${mine.map(s => `<li><div class="team-grow"><b>${long(s.day)}</b><span>${time(s)} Uhr${s.area ? " · " + esc(s.area) : ""}${s.break_min ? ` · ${s.break_min} Min. Pause` : ""}${s.note ? " · " + esc(s.note) : ""}</span></div>${T.swaps.some(w => w.shift_id === s.id && ["offen", "zugesagt"].includes(w.status)) ? pill("Tausch läuft", "warn") : btn("Tauschen", "swap", s.id)}</li>`).join("")}</ul>` : `<p class="team-hint">Aktuell bist du nicht eingeteilt.</p>`}</section>` : ""}
  <section class="team-card">${head}${wide ? grid() : dayList()}
  ${T.shifts.length ? `<div class="team-legend">${T.shifts.some(s => s.user_id === T.me) ? `<span><i style="background:var(--auto-soft)"></i>Deine Schicht</span>` : ""}<span><i style="background:var(--warn-soft)"></i>Offen, noch zu besetzen</span>${T.manager ? `<span><i style="border:1px dashed var(--fg-3)"></i>Entwurf, nur für dich sichtbar</span>` : ""}</div>` : ""}</section>`;
}
function grid() {
  const T = V.T, former = [...new Set(T.shifts.filter(s => s.user_id && !person(s.user_id)).map(s => s.user_id))];
  const rows = [{ id: null, name: "Offen" }, ...T.people, ...former.map(id => ({ id, name: nameOf(id, T.shifts.find(s => s.user_id === id)) }))];
  return `<div class="team-scroll"><table class="team-grid"><thead><tr><th scope="col">Person</th>${T.days.map(d => `<th scope="col" class="${d.day === T.today ? "today" : ""}">${WD[at(d.day).getDay()]} ${short(d.day)}${d.holiday ? `<small>${esc(d.holiday)}</small>` : ""}</th>`).join("")}</tr></thead><tbody>
  ${rows.filter(p => p.id || T.manager || T.shifts.some(s => !s.user_id)).map(p => {
    const own = T.shifts.filter(s => s.user_id === p.id), h = own.reduce((n, s) => n + hours(s), 0);
    return `<tr><th scope="row">${esc(p.name)}${p.id && h && (T.manager || p.id === T.me) ? `<small>${num(Math.round(h * 10) / 10)} Std.</small>` : ""}</th>${T.days.map(d => {
      const a = p.id && freeOn(p.id, d.day);
      return `<td class="${a ? "off" : ""}">${a ? `<span class="team-off">${a.kind === "krank" ? "Krank" : "Urlaub"}</span>` : ""}${own.filter(s => s.day === d.day).map(s => shiftBox(s)).join("")}${T.manager && !a && (!p.id || person(p.id)) ? `<button type="button" class="team-add" data-t="new" data-id="${d.day}" data-who="${p.id || ""}" aria-label="Schicht für ${esc(p.name)} am ${short(d.day)} anlegen">+</button>` : ""}</td>`;
    }).join("")}</tr>`;
  }).join("")}</tbody></table></div>`;
}
function dayList() {
  const T = V.T;
  return T.days.map(d => {
    const ss = T.shifts.filter(s => s.day === d.day), off = T.manager ? T.people.filter(p => freeOn(p.id, d.day)) : [];
    return `<div class="team-day ${d.day === T.today ? "today" : ""}"><h3>${long(d.day)}${d.holiday ? pill(esc(d.holiday), "warn") : ""}${T.manager ? `<button type="button" class="team-add" data-t="new" data-id="${d.day}" aria-label="Schicht am ${short(d.day)} anlegen">+ Schicht</button>` : ""}</h3>
    ${ss.map(s => shiftBox(s, true)).join("") || `<span class="team-off" style="padding:0">Keine Schichten</span>`}${off.map(p => `<span class="team-off">${esc(p.name)}: ${freeOn(p.id, d.day).kind === "krank" ? "krank" : "Urlaub"}</span>`).join("")}</div>`;
  }).join("");
}
function shiftDialog(s, day, who) {
  const T = V.T, last = T.shifts.filter(x => x.day <= (day || T.today)).pop();
  const v = s || { day: day || (T.today >= T.week && T.today <= add(T.week, 6) ? T.today : T.week), user_id: who || "", start: last?.start || "08:00", end: last?.end || "16:30", break_min: last?.break_min ?? 30, area: last?.area || "", note: "", published: false };
  dialog(s ? "Schicht bearbeiten" : "Neue Schicht", `
    <label class="wide">Person<select name="user_id"><option value="">Offen, noch zu besetzen</option>${T.people.map(p => `<option value="${p.id}" ${p.id === v.user_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
    <label class="wide">Tag<input type="date" name="day" required value="${v.day}"></label>
    <label>Beginn<input type="time" name="start" required value="${v.start}"></label><label>Ende<input type="time" name="end" required value="${v.end}"></label>
    <label>Pause in Minuten<input type="number" name="break_min" min="0" max="240" inputmode="numeric" value="${v.break_min}"></label>
    <label>Bereich<input name="area" maxlength="60" placeholder="z. B. Lager, Büro" value="${esc(v.area)}"></label>
    <label class="wide">Hinweis<input name="note" maxlength="300" value="${esc(v.note)}"></label>
    <label class="wide team-check"><input type="checkbox" name="published" ${v.published ? "checked" : ""}><span>Freigegeben: Das Team sieht die Schicht</span></label>`,
  f => V.ctx.api(s ? "PUT" : "POST", "/api/team/shifts" + (s ? "/" + s.id : ""), f),
  { note: "Endet die Schicht vor dem Beginn, zählt sie bis zum nächsten Tag.", del: s && (() => V.ctx.api("DELETE", "/api/team/shifts/" + s.id)), delText: "Schicht löschen" });
}

/* ---------- Tausch ---------- */
async function swapDialog(id) {
  const T = V.T, s = T.mine.find(x => x.id === id) || T.shifts.find(x => x.id === id);
  // Gegenschichten aus dieser und der angezeigten Woche des Tauschs
  let other = [];
  try {
    const wk = await Promise.all([0, 7].map(n => V.ctx.api("GET", "/api/team?week=" + add(s.day, n))));
    other = wk.flatMap(w => w.shifts).filter(x => x.published && x.user_id && x.user_id !== T.me && x.day >= T.today && person(x.user_id));
  } catch (e) { V.ctx.toast(e.message); return; }
  dialog("Schicht tauschen", `<p class="wide" style="margin:0">Deine Schicht: <b>${esc(when(s))}</b></p>
    <label class="wide">Was möchtest du?<select name="what"><option value="">Abgeben: Alle im Team fragen</option>
      <optgroup label="Abgeben an">${T.people.filter(p => p.id !== T.me).map(p => `<option value="p:${p.id}">${esc(p.name)}</option>`).join("")}</optgroup>
      ${other.length ? `<optgroup label="Tauschen gegen">${other.map(x => `<option value="s:${x.id}">${esc(nameOf(x.user_id))}: ${esc(when(x))}</option>`).join("")}</optgroup>` : ""}</select></label>
    <label class="wide">Nachricht (freiwillig)<input name="note" maxlength="300"></label>`,
  f => V.ctx.api("POST", `/api/team/shifts/${id}/swap`, { note: f.note, ...(f.what[0] === "p" ? { to_user: f.what.slice(2) } : f.what[0] === "s" ? { return_shift_id: f.what.slice(2) } : {}) }),
  { save: "Anfragen", note: "Die Schicht bleibt deine, bis die andere Person zusagt und der Inhaber genehmigt." });
}
function vSwap() {
  const T = V.T, me = T.me;
  const st = { offen: ["Wartet auf Zusage", "warn"], zugesagt: ["Wartet auf den Inhaber", "blue"], genehmigt: ["Genehmigt", "green"], abgelehnt: ["Abgelehnt", "crit"], zurueckgezogen: ["Zurückgezogen", ""] };
  const text = w => {
    const a = w.from_user ? nameOf(w.from_user) : null, b = w.accepted_by || w.to_user, you = a === "Du";
    if (!a) return `${esc(nameOf(b))} ${b === me ? "möchtest" : "möchte"} eine offene Schicht übernehmen`;
    if (w.return_shift) return `${esc(a)} ${you ? "möchtest" : "möchte"} mit ${b === me ? "dir" : esc(nameOf(b))} tauschen`;
    return `${esc(a)} ${you ? "möchtest" : "möchte"} eine Schicht abgeben${b ? ` an ${b === me ? "dich" : esc(nameOf(b))}` : ", egal an wen"}`;
  };
  const row = w => {
    const x = [], open = ["offen", "zugesagt"].includes(w.status);
    if (w.status === "offen" && w.from_user !== me && (w.to_user === me || !w.to_user)) { x.push(btn("Übernehmen", "sw-accept", w.id, "team-main")); if (w.to_user === me) x.push(btn("Ablehnen", "sw-decline", w.id)); }
    if (T.manager && w.status === "zugesagt") x.push(btn("Genehmigen", "sw-approve", w.id, "team-main"));
    if (T.manager && open) x.push(btn("Nicht genehmigen", "sw-reject", w.id));
    if (open && me === (w.from_user || w.accepted_by)) x.push(btn("Zurückziehen", "sw-withdraw", w.id));
    return `<li><div class="team-grow"><b>${text(w)}</b><span>${esc(when(w.shift))}${w.return_shift ? `<br>gegen ${esc(when(w.return_shift))}` : ""}${w.note ? `<br>„${esc(w.note)}“` : ""}</span></div>${pill(...st[w.status])}<div class="team-acts">${x.join("")}</div></li>`;
  };
  const act_ = T.swaps.filter(w => ["offen", "zugesagt"].includes(w.status)), old = T.swaps.filter(w => !act_.includes(w));
  return `<section class="team-card"><h2>Offene Anfragen</h2><p class="team-hint">Erst sagt die andere Person zu, dann genehmigt der Inhaber. Danach ändert sich der Plan von selbst.</p>${act_.length ? `<ul class="team-list">${act_.map(row).join("")}</ul>` : `<div class="team-empty">Keine offenen Anfragen. Zum Tauschen im Schichtplan auf die eigene Schicht tippen.</div>`}</section>
  ${old.length ? `<section class="team-card"><h2>Erledigt in den letzten 14 Tagen</h2><ul class="team-list" style="margin-top:8px">${old.map(row).join("")}</ul></section>` : ""}`;
}

/* ---------- Urlaub und Krankmeldung ---------- */
const absPill = a => pill(...({ beantragt: ["Wartet auf Genehmigung", "warn"], genehmigt: ["Genehmigt", "green"], abgelehnt: ["Abgelehnt", "crit"], gemeldet: ["Gemeldet", "warn"], gesehen: ["Vom Inhaber gesehen", "green"] }[a.status]));
const days = n => `${num(n)} ${+n === 1 ? "Urlaubstag" : "Urlaubstage"}`;
function vFree() {
  const T = V.T, me = person(T.me), b = me?.balance;
  const own = T.absences.filter(a => a.user_id === T.me), rest = T.absences.filter(a => a.user_id !== T.me);
  const todo = rest.filter(a => ["beantragt", "gemeldet"].includes(a.status)), past = rest.filter(a => !todo.includes(a) && a.status !== "abgelehnt" && a.to_date >= T.today);
  const row = a => {
    const x = [], mine = a.user_id === T.me, owns = T.manager;
    if (a.status === "beantragt" && owns) x.push(btn("Genehmigen", "ab-approve", a.id, "team-main"), btn("Ablehnen", "ab-reject", a.id));
    if (a.status === "gemeldet" && owns && !mine) x.push(btn("Zur Kenntnis genommen", "ab-seen", a.id, "team-main"));
    if (a.kind === "krank") x.push(btn("Ende ändern", "ab-end", a.id));
    if (owns || a.status === "beantragt" || a.status === "gemeldet") x.push(btn(a.kind === "urlaub" && mine && !owns ? "Zurückziehen" : "Löschen", "ab-cancel", a.id));
    const clash = owns && a.shifts && todo.includes(a) ? `<br><span class="team-warn">${a.shifts === 1 ? "Eine Schicht fällt" : num(a.shifts) + " Schichten fallen"} in diese Zeit und ${a.shifts === 1 ? "wird" : "werden"} dann offen.</span>` : "";
    return `<li><div class="team-grow"><b>${mine ? "" : esc(nameOf(a.user_id)) + ": "}${a.kind === "krank" ? "Krankmeldung" : "Urlaub"}</b><span>${range(a.from_date, a.to_date)}${a.kind === "urlaub" ? " · " + days(a.days) : " · voraussichtlich"}${a.note ? `<br>„${esc(a.note)}“` : ""}${clash}</span></div>${absPill(a)}<div class="team-acts">${x.join("")}</div></li>`;
  };
  return `<div class="team-acts">${me ? btn(T.manager ? "Urlaub eintragen" : "Urlaub beantragen", "vac", "", "team-main") + btn("Krank melden", "sick") : ""}</div>
  ${T.manager ? `<section class="team-card"><h2>Zu entscheiden</h2><p class="team-hint">Neue Urlaubsanträge${T.seesSick ? " und Krankmeldungen" : ""} aus dem Team</p>${todo.length ? `<ul class="team-list">${todo.map(row).join("")}</ul>` : `<div class="team-empty">Nichts offen.</div>`}</section>` : ""}
  ${me ? `<section class="team-card"><h2>${T.manager ? "Deine Einträge" : "Dein Urlaub"} ${T.year}</h2>${b.total !== null ? `<div class="team-stats" style="margin-top:10px"><div><b>${num(b.left)}</b><span>Tage übrig</span></div><div><b>${num(b.taken)}</b><span>genehmigt</span></div><div><b>${num(b.pending)}</b><span>beantragt</span></div><div><b>${num(b.total)}</b><span>Anspruch im Jahr</span></div></div>` : `<p class="team-hint">Der Jahresanspruch ist noch nicht hinterlegt.${b.taken ? ` Bisher genehmigt: ${days(b.taken)}.` : ""}</p>`}${own.length ? `<ul class="team-list">${own.map(row).join("")}</ul>` : `<div class="team-empty">Noch keine Einträge.</div>`}</section>` : ""}
  ${T.manager ? `<section class="team-card"><h2>Aktuell und geplant</h2>${past.length ? `<ul class="team-list" style="margin-top:8px">${past.map(row).join("")}</ul>` : `<div class="team-empty" style="margin-top:10px">Niemand ist abwesend.</div>`}</section>
  <section class="team-card"><h2>Urlaubskonten ${T.year}</h2><p class="team-hint">Gezählt werden die Arbeitstage der Person ohne bundesweite Feiertage. Feiertage einzelner Bundesländer und Resturlaub aus dem Vorjahr sind nicht berücksichtigt.</p><ul class="team-list">${T.people.map(p => `<li><div class="team-grow"><b>${esc(p.name)}</b><span>${p.balance.total === null ? "Anspruch noch nicht hinterlegt" : `${num(p.balance.left)} von ${num(p.balance.total)} Tagen übrig`}${p.balance.pending ? `, ${num(p.balance.pending)} beantragt` : ""} · arbeitet ${p.work_days.map(d => WD[d % 7]).join(", ")}</span></div>${btn("Ändern", "profile", p.id)}</li>`).join("")}</ul></section>` : ""}
  <p class="team-note" style="margin:0">Bei Krankmeldungen speichert das System nur Beginn und voraussichtliches Ende, nie einen Grund. Sehen können sie nur die Person selbst und der Inhaber. Nach 24 Monaten werden sie gelöscht.</p>`;
}
function absenceDialog(kind) {
  const T = V.T, sick = kind === "krank", others = sick ? T.seesSick : T.manager;
  dialog(sick ? "Krank melden" : T.manager ? "Urlaub eintragen" : "Urlaub beantragen", `
    ${others ? `<label class="wide">Person<select name="user_id">${T.people.map(p => `<option value="${p.id}" ${p.id === T.me ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>` : ""}
    <label>${sick ? "Krank seit" : "Erster Tag"}<input type="date" name="from" required value="${sick ? T.today : ""}" ${sick ? `min="${add(T.today, -14)}" max="${add(T.today, 1)}"` : T.manager ? "" : `min="${T.today}"`}></label>
    <label>${sick ? "Voraussichtlich bis" : "Letzter Tag"}<input type="date" name="to" required value="${sick ? T.today : ""}"></label>
    ${sick ? "" : `<label class="wide">Nachricht (freiwillig)<input name="note" maxlength="300"></label>`}`,
  f => V.ctx.api("POST", "/api/team/absences", { kind, ...f }),
  { save: sick ? "Krank melden" : T.manager ? "Eintragen" : "Beantragen", note: sick ? "Bitte keinen Grund nennen, er wird nicht gebraucht. Bist du länger als drei Kalendertage krank, muss ein Arzt das feststellen. Dein Betrieb kann das auch früher verlangen." : "" });
}
function endDialog(a) {
  dialog("Ende der Krankmeldung", `<label class="wide">Voraussichtlich bis<input type="date" name="to" required min="${a.from_date}" value="${a.to_date}"></label>`,
    f => V.ctx.api("PUT", "/api/team/absences/" + a.id, f), { note: "Früher gesund? Trage den letzten Krankheitstag ein." });
}
function profileDialog(p) {
  dialog(p.name, `<label class="wide">Urlaubstage im Jahr<input name="vacation_days" inputmode="decimal" placeholder="z. B. 28" value="${p.vacation_days === null ? "" : num(p.vacation_days)}"></label>
    <fieldset class="wide"><legend>Arbeitstage</legend>${[1, 2, 3, 4, 5, 6, 7].map(d => `<label class="team-check"><input type="checkbox" name="wd" value="${d}" ${p.work_days.includes(d) ? "checked" : ""}><span>${WD[d % 7]}</span></label>`).join("")}</fieldset>`,
  (f, form) => V.ctx.api("PUT", "/api/team/people/" + p.id, { vacation_days: f.vacation_days, work_days: [...form.querySelectorAll("[name=wd]:checked")].map(i => +i.value) }));
}

/* ---------- Schulungen ---------- */
const course = () => V.C.trainings.find(t => t.id === V.open);
function vCourses() {
  const C = V.C, pub = C.trainings.filter(t => t.published), must = pub.filter(t => t.required), done = must.filter(t => t.done_at).length;
  const card = t => `<button type="button" class="team-course" data-t="course" data-id="${t.id}"><div class="team-tags">${!t.published ? pill("Entwurf", "warn") : t.done_at ? pill("Abgeschlossen", "green") : t.required ? pill("Noch offen", "blue") : pill("Freiwillig")}${t.video ? pill("Mit Video") : ""}</div><b>${esc(t.title)}</b><p>${esc(t.summary)}</p>${C.manager && t.published ? `<span class="team-hint" style="margin:0">${C.people.filter(p => t.done.some(d => d.user_id === p.id)).length} von ${C.people.length} haben abgeschlossen</span>` : ""}</button>`;
  return `${must.length ? `<section class="team-card"><h2>Dein Fortschritt</h2><div class="team-progress"><i style="width:${done / must.length * 100}%"></i></div><p class="team-hint" style="margin:0">${done} von ${must.length} Pflichtschulungen abgeschlossen</p></section>` : ""}
  ${C.manager ? `<div class="team-acts">${btn("+ Neue Schulung", "c-new", "", "team-main")}${!C.trainings.length ? btn("Drei Vorlagen einfügen", "c-tpl") : ""}</div>` : ""}
  ${C.trainings.length ? `<div class="team-courses">${C.trainings.map(card).join("")}</div>` : `<div class="team-empty">${C.manager ? "Noch keine Schulungen. Mit den Vorlagen geht es am schnellsten, eigene Videos lädst du danach hoch." : "Noch keine Schulungen."}</div>`}`;
}
function vCourse() {
  const C = V.C, t = course();
  if (!t) { V.open = null; return vCourses(); }
  const steps = t.body.split("\n").map(x => x.trim()).filter(Boolean);
  return `<div>${btn("← Alle Schulungen", "c-back")}</div><section class="team-card"><h2 style="font-size:19px">${esc(t.title)}</h2><p class="team-hint">${esc(t.summary)}</p>
  ${t.video ? `<video class="team-video" controls playsinline preload="metadata" src="/api/team/trainings/${t.id}/video?v=${t.video_size}"></video>` : ""}
  ${steps.length ? `<ol class="team-steps">${steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
  ${!t.published ? pill("Entwurf, nur für dich sichtbar", "warn") : t.done_at ? pill(`Abgeschlossen am ${new Date(t.done_at).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })}`, "green") : btn("Gelesen und verstanden", "c-done", t.id, "team-main")}</section>
  ${C.manager ? `<section class="team-card"><h2>Verwalten</h2><p class="team-hint">Videos als MP4 oder WebM, höchstens ${C.maxMb} MB</p><div class="team-acts">${btn("Bearbeiten", "c-edit", t.id)}${btn(t.video ? "Video ersetzen" : "Video hochladen", "c-video", t.id)}${t.video ? btn("Video entfernen", "c-novideo", t.id) : ""}</div><p class="team-note" id="team-up" role="status"></p></section>
  ${t.published ? `<section class="team-card"><h2>Wer hat abgeschlossen?</h2><ul class="team-list" style="margin-top:8px">${C.people.map(p => { const d = t.done.find(x => x.user_id === p.id); return `<li><div class="team-grow">${esc(p.name)}</div>${d ? pill(new Date(d.at).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }), "green") : pill("Noch offen")}</li>`; }).join("")}</ul></section>` : ""}` : ""}`;
}
function courseDialog(t) {
  const v = t || { title: "", summary: "", body: "", required: true, published: false };
  dialog(t ? "Schulung bearbeiten" : "Neue Schulung", `<label class="wide">Titel<input name="title" required maxlength="150" value="${esc(v.title)}"></label>
    <label class="wide">Worum geht es?<input name="summary" maxlength="300" value="${esc(v.summary)}"></label>
    <label class="wide">Schritte, einer pro Zeile<textarea name="body" maxlength="10000">${esc(v.body)}</textarea></label>
    <label class="wide team-check"><input type="checkbox" name="required" ${v.required ? "checked" : ""}><span>Pflicht für alle</span></label>
    <label class="wide team-check"><input type="checkbox" name="published" ${v.published ? "checked" : ""}><span>Veröffentlicht: Das Team sieht die Schulung</span></label>
    ${t && t.published ? `<label class="wide team-check"><input type="checkbox" name="again"><span>Alle sollen neu bestätigen, weil sich etwas Wichtiges geändert hat</span></label>` : ""}`,
  async f => { const r = await V.ctx.api(t ? "PUT" : "POST", "/api/team/trainings" + (t ? "/" + t.id : ""), f); if (r.id) V.open = r.id; return r; },
  { note: t ? "" : "Das Video lädst du im nächsten Schritt hoch.", del: t && (() => V.ctx.api("DELETE", "/api/team/trainings/" + t.id)), delText: "Schulung löschen" });
}
function uploadVideo(id) {
  const v = V, input = document.createElement("input");
  input.type = "file"; input.accept = "video/mp4,video/webm";
  input.addEventListener("change", () => {
    const f = input.files[0], out = document.getElementById("team-up"); if (!f) return;
    if (!["video/mp4", "video/webm"].includes(f.type)) return v.ctx.toast("Bitte ein Video als MP4 oder WebM wählen.");
    if (f.size > v.C.maxMb * 1048576) return v.ctx.toast(`Das Video ist zu groß (höchstens ${v.C.maxMb} MB).`);
    v.root.querySelectorAll("button").forEach(b => b.disabled = true);
    const x = new XMLHttpRequest(); // fetch zeigt keinen Fortschritt beim Hochladen
    x.open("POST", `/api/team/trainings/${id}/video`); x.setRequestHeader("X-COS", "1"); x.setRequestHeader("Content-Type", f.type);
    x.upload.onprogress = e => { if (out) out.textContent = `Wird hochgeladen: ${Math.round(e.loaded / f.size * 100)} %. Bitte die Seite offen lassen.`; };
    x.onloadend = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch (_) {}
      v.ctx.toast(x.status === 200 ? d.message : d.error || "Das Hochladen hat nicht geklappt. Bitte noch einmal versuchen.");
      if (v === V) load();
    };
    x.send(f);
  });
  input.click();
}

/* ---------- Dialog und Klicks ---------- */
function dialog(title, fields, save, { save: label = "Speichern", note, del, delText } = {}) {
  const d = document.createElement("dialog"); d.className = "team-dlg"; d.setAttribute("aria-label", title);
  d.innerHTML = `<form><h2>${esc(title)}</h2><div class="team-fields">${fields}</div>${note ? `<p class="team-note">${esc(note)}</p>` : ""}<p class="team-err" role="alert" hidden></p><footer>${del ? `<button type="button" class="team-btn team-red" data-del>${delText}</button>` : ""}<button type="button" class="team-btn" data-x>Abbrechen</button><button class="team-btn team-main">${label}</button></footer></form>`;
  const form = d.firstChild, err = d.querySelector(".team-err");
  const go = async fn => {
    form.querySelectorAll("button").forEach(b => b.disabled = true); err.hidden = true;
    try { const r = await fn(); d.close(); V.ctx.toast(r.message || "Gespeichert."); load(); }
    catch (e) { err.textContent = e.message; err.hidden = false; form.querySelectorAll("button").forEach(b => b.disabled = false); }
  };
  form.addEventListener("submit", e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form)); form.querySelectorAll("input[type=checkbox]").forEach(i => { f[i.name] = i.checked; });
    go(() => save(f, form));
  });
  d.querySelector("[data-x]").addEventListener("click", () => d.close());
  const b = d.querySelector("[data-del]");
  if (b) b.addEventListener("click", () => { if (b.dataset.sure) go(del); else { b.dataset.sure = "1"; b.textContent = "Wirklich löschen?"; } });
  d.addEventListener("close", () => d.remove());
  document.body.append(d); d.showModal();
}
function onClick(e) {
  const b = e.target.closest("[data-t]"); if (!b) return;
  const t = b.dataset.t, id = b.dataset.id, T = V.T, P = "/api/team";
  if (t === "retry") { V.err = null; draw(); load(); }
  else if (t === "tab") { V.tab = id; V.open = null; V.err = null; draw(); load(); V.root.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }); }
  else if (t === "week") { V.week = +id ? add(T.week, +id) : T.today; load(); }
  else if (t === "new") shiftDialog(null, id, b.dataset.who);
  else if (t === "publish") act("POST", `${P}/weeks/${T.week}/publish`, {}, b);
  else if (t === "copy") act("POST", `${P}/weeks/${T.week}/copy`, {}, b);
  else if (t === "shift") {
    const s = T.shifts.find(x => x.id === id);
    if (T.manager) shiftDialog(s);
    else if (T.swaps.some(w => w.shift_id === id && ["offen", "zugesagt"].includes(w.status))) V.ctx.toast("Für diese Schicht läuft schon eine Anfrage. Du findest sie unter „Tausch“.");
    else if (s.user_id) swapDialog(id);
    else dialog("Offene Schicht übernehmen?", `<p class="wide" style="margin:0">${esc(when(s))}${s.note ? `<br>${esc(s.note)}` : ""}</p>`, () => V.ctx.api("POST", `${P}/shifts/${id}/claim`, {}), { save: "Übernehmen", note: "Der Inhaber bestätigt die Übernahme noch." });
  }
  else if (t === "swap") swapDialog(id);
  else if (t.startsWith("sw-")) act("POST", `${P}/swaps/${id}/${t.slice(3)}`, {}, b);
  else if (t === "ab-end") endDialog(T.absences.find(a => a.id === id));
  else if (t === "ab-cancel" && !b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Wirklich?"; b.classList.add("team-red"); }
  else if (t.startsWith("ab-")) act("POST", `${P}/absences/${id}/${t.slice(3)}`, {}, b);
  else if (t === "vac") absenceDialog("urlaub");
  else if (t === "sick") absenceDialog("krank");
  else if (t === "profile") profileDialog(person(id));
  else if (t === "course") { V.open = id; draw(); window.scrollTo(0, 0); V.root.querySelector("button")?.focus({ preventScroll: true }); }
  else if (t === "c-back") { V.open = null; draw(); load(); }
  else if (t === "c-new") courseDialog();
  else if (t === "c-edit") courseDialog(course());
  else if (t === "c-tpl") act("POST", `${P}/trainings/templates`, {}, b);
  else if (t === "c-done") act("POST", `${P}/trainings/${id}/done`, { revision: course().revision }, b);
  else if (t === "c-video") uploadVideo(id);
  else if (t === "c-novideo") act("DELETE", `${P}/trainings/${id}/video`, undefined, b);
}

let wasWide = null;
window.addEventListener("resize", () => {
  if (!V || !V.root.isConnected || V.tab !== "plan" || !V.T) return;
  const w = V.root.clientWidth >= 860; if (w !== wasWide) { wasWide = w; draw(); }
});

window.CosTeam = { render, refresh };
})();
