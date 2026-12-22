(function () {
"use strict";
/* Tourenplanung im Büro: CosTouren.render(el, ctx), ctx: api, toast, copy, dialog (lgDialog aus app.js), company.
   Die Übersicht ist eine eigene Skizze aus Postleitzahl-Mittelpunkten. Es wird nichts an einen Kartendienst geschickt. */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const at = d => new Date(d + "T12:00:00");
const add = (d, n) => { const x = at(d); x.setDate(x.getDate() + n); return x.toLocaleDateString("sv-SE"); };
const long = d => at(d).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
const short = d => at(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
const hm = m => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.round(m) % 60).padStart(2, "0")}`;
const dur = m => (m >= 60 ? `${Math.floor(m / 60)} Std ${m % 60} Min` : `${m} Min`);
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const col = i => `var(--t${i < 8 ? i + 1 : 0})`;
const STEP = { zuteilen: ["Ware noch zuteilen", "warn"], packen: ["noch packen", "warn"], gepackt: ["Lieferschein fehlt", "warn"], bereit: ["bereit", "green"], unterwegs: ["unterwegs", "blue"], zugestellt: ["zugestellt", "green"] };
const STATE = { entwurf: ["Entwurf", ""], freigegeben: ["Freigegeben", "blue"], unterwegs: ["Unterwegs", "warn"], fertig: ["Fertig", "green"] };
const DAYS = [[1, "Mo"], [2, "Di"], [3, "Mi"], [4, "Do"], [5, "Fr"], [6, "Sa"], [0, "So"]];
const pill = ([t, c]) => `<span class="pill ${c}">${t}</span>`;
const $ = s => document.querySelector(s);
const win = o => [o.from_min != null ? "ab " + hm(o.from_min) : "", o.to_min != null ? "bis " + hm(o.to_min) : ""].filter(Boolean).join(" ");

let V = null; // { el, ctx, day, D (Daten), why (Gründe je Auftrag), hot (hervorgehobene Tour), seq }

function render(el, ctx) {
  if (!document.querySelector('link[href="/touren.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/touren.css"; document.head.append(l); }
  const keep = V && V.ctx.company.id === ctx.company.id;
  V = { el, ctx, day: keep ? V.day : null, D: keep ? V.D : null, why: keep ? V.why : {}, hot: null, seq: 0 };
  el.innerHTML = `<div class="tp"></div>`;
  V.root = el.firstChild;
  V.root.addEventListener("click", onClick);
  V.root.addEventListener("change", e => { if (e.target.id === "tp-day" && e.target.value) { V.day = e.target.value; load(); } });
  draw();
  return load();
}
const refresh = () => { if (V && V.root.isConnected) return load(true); };
async function load(quiet) {
  const v = V, n = ++v.seq;
  try { const D = await v.ctx.api("GET", "/api/touren" + (v.day ? "?day=" + v.day : "")); if (n !== v.seq) return; v.D = D; v.day = D.day; v.err = null; }
  catch (e) { if (n !== v.seq || quiet) return; v.err = e.message; }
  if (v === V) draw();
}

function reason(o) {
  if (o.problem) return `${o.problem}. Bitte beim Kunden die Postleitzahl eintragen.`;
  if (o.later) return `Wunschtermin ab ${short(o.deliver_on)}`;
  if (V.why[V.day]?.[o.id]) return V.why[V.day][o.id];
  if (o.closed_days.includes(at(V.day).getDay())) return "Der Kunde nimmt an diesem Wochentag nichts an";
  if (o.returned) return "Beim letzten Mal nicht zugestellt";
  return "";
}
function draw() {
  const D = V.D;
  if (V.err) { V.root.innerHTML = `<div class="card"><p class="err">${esc(V.err)}</p><button class="btn" type="button" data-tp="load">Noch einmal laden</button></div>`; return; }
  if (!D) { V.root.innerHTML = `<div class="card muted">Wird geladen …</div>`; return; }
  const past = D.day < D.today, stops = D.tours.reduce((n, t) => n + t.stops.length, 0), due = D.open.filter(o => !o.later);
  const plan = !past && D.vehicles.length && !D.depot.problem;
  V.root.innerHTML = `
  <div class="tp-bar"><button class="btn small" type="button" data-tp="prev" aria-label="Tag davor">‹</button><input type="date" id="tp-day" value="${D.day}" aria-label="Tag"><button class="btn small" type="button" data-tp="next" aria-label="Tag danach">›</button>
    <strong>${long(D.day)}</strong><button class="btn" type="button" data-tp="cars">Fahrzeuge</button>${plan ? `<button class="btn primary" type="button" data-tp="plan">${D.tours.some(t => t.state === "entwurf") ? "Neu planen" : "Touren planen"}</button>` : ""}</div>
  ${D.depot.problem ? `<div class="banner">Die Planung braucht den Startort: ${esc(D.depot.problem)}. Bitte unter „Firma & Preise“ die Postleitzahl der Firma eintragen.</div>` : ""}
  ${D.late.length ? `<div class="banner"><b>Noch offen von früher:</b> ${D.late.map(t => `<button class="tp-link" type="button" data-tp="goto" data-id="${t.day}">${esc(t.no)} vom ${short(t.day)}</button>`).join(", ")}. Bitte die Zustellung bestätigen oder „Nicht zugestellt“ wählen.</div>` : ""}
  ${!D.vehicles.length ? `<div class="card"><h2>Erstes Fahrzeug anlegen</h2><p class="hint">Mit Platz für Packstücke und üblichem Fahrer. Danach verteilt das System die offenen Lieferungen, rechnet Reihenfolge und Ankunftszeiten und legt dir die Touren zur Freigabe vor.</p><button class="btn primary" type="button" data-tp="car">Fahrzeug anlegen</button></div>` : ""}
  ${D.tours.length || due.length ? `<div class="card tp-sum"><div><b>${D.tours.length}</b><span>${D.tours.length === 1 ? "Tour" : "Touren"}</span></div><div><b>${stops}</b><span>${stops === 1 ? "Halt" : "Halte"}</span></div><div><b>${D.tours.reduce((n, t) => n + t.km, 0)}</b><span>km geschätzt</span></div><div><b>${due.length}</b><span>${due.length === 1 ? "Auftrag" : "Aufträge"} nicht eingeplant</span></div></div>` : ""}
  ${D.depot.lat != null && (D.tours.length || due.some(o => o.lat != null)) ? `<div class="card tp-map"></div>` : ""}
  ${D.tours.length ? `<div class="tp-grid">${D.tours.map(card).join("")}</div>` : ""}
  <div class="card"><h2>${D.tours.length ? "Nicht eingeplant" : "Offene Lieferungen"}</h2>${openTable(D)}</div>
  <p class="note" style="margin:0">Kilometer und Zeiten sind Schätzwerte aus den Postleitzahlen, ohne Verkehr und ohne genaue Straße. Postleitzahlen: <a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a>, <a href="https://creativecommons.org/licenses/by/4.0/deed.de" target="_blank" rel="noopener">CC BY 4.0</a>. Es werden keine Kundenadressen an einen Kartendienst gesendet.</p>`;
  drawMap();
}
function openTable(D) {
  if (!D.open.length) return `<div class="empty">Alles eingeplant. Neue Aufträge mit Ware erscheinen hier von selbst.</div>`;
  const past = D.day < D.today;
  return `<div class="tbl-wrap"><table><thead><tr><th>Auftrag</th><th>Kunde</th><th class="r">Packstücke</th><th>Stand</th><th>Hinweis</th><th></th></tr></thead><tbody>${D.open.map(o => `<tr><td class="num">${esc(o.no)}</td><td>${esc(o.customer)}<br><span class="muted">${esc([o.zip, o.city].filter(Boolean).join(" "))}${win(o) ? ` · Annahme ${win(o)}` : ""}</span></td><td class="r num">${o.packages}</td><td>${o.returned ? pill(["zurück", "warn"]) : pill(STEP[o.step])}</td><td class="muted">${esc(reason(o))}</td>
    <td><div class="row-actions">${!past && D.tours.some(t => ["entwurf", "freigegeben"].includes(t.state)) ? `<button class="btn small" type="button" data-tp="move" data-id="${o.id}">Auf Tour setzen</button>` : ""}<button class="btn small" type="button" data-tp="wish" data-id="${o.id}">Wunschtermin</button><button class="btn small" type="button" data-tp="times" data-id="${o.customer_id}">Lieferzeiten</button></div></td></tr>`).join("")}</tbody></table></div>`;
}
function card(t, i) {
  const edit = ["entwurf", "freigegeben"].includes(t.state) && !t.started_at, D = V.D, b = (a, l, c = "") => `<button class="btn small ${c}" type="button" data-tp="${a}" data-id="${t.id}">${l}</button>`;
  return `<section class="card tp-card"><header><h2><i style="background:${col(i)}"></i>${esc(t.no)}</h2>${pill(STATE[t.state])}</header>
  <p class="tp-meta"><b>${esc(t.vehicle)}</b>${t.plate ? " · " + esc(t.plate) : ""} · ${t.driver ? esc(t.driver) + (t.driver_id ? "" : " (ohne Handy-App)") : "noch kein Fahrer"}</p>
  <p class="tp-meta">${hm(t.start_min)} bis ${hm(t.end_min)} Uhr · ${t.km} km · ${dur(t.drive_min)} Fahrt${t.break_min ? ` · ${t.break_min} Min Pause` : ""} · ${t.packages}${t.max_packages ? ` von ${t.max_packages}` : ""} Packstücke</p>
  ${t.warnings.length ? `<ul class="tp-warn">${t.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
  <ol class="tp-stops">${t.stops.map((s, k) => `<li class="${s.done ? "done" : ""}"><span class="no" style="border-color:${col(i)}">${s.pos}</span><time>${hm(s.arrive_min)}</time><div><b>${esc(s.customer)}</b><span class="muted">${esc([s.street, [s.zip, s.city].filter(Boolean).join(" ")].filter(Boolean).join(", "))} <button class="tp-link" type="button" data-tp="copy" data-id="${esc([s.street, [s.zip, s.city].filter(Boolean).join(" ")].filter(Boolean).join(", "))}">kopieren</button></span>
    ${win(s) || s.rough ? `<span class="muted">${[win(s) ? "Annahme " + win(s) : "", s.rough ? "Lage nur ungefähr bekannt" : ""].filter(Boolean).join(" · ")}</span>` : ""}
    ${s.orders.map(o => `<div class="ord"><span class="num">${esc(o.no)}</span><span class="muted" style="display:inline">${pl(o.packages, "Packstück", "Packstücke")}</span>${pill(o.handed && !o.out && edit ? ["zweiter Versuch", "warn"] : STEP[o.step])}${edit ? `<button class="tp-link" type="button" data-tp="move" data-id="${o.id}">verschieben</button>` : ""}${o.step === "unterwegs" && !edit ? `<button class="tp-link" type="button" data-tp="fail" data-id="${o.id}">nicht zugestellt</button>` : ""}</div>`).join("")}</div>
    ${edit && t.stops.length > 1 ? `<div class="tp-mv"><button type="button" data-tp="up" data-id="${t.id}" data-pos="${s.pos}" ${k ? "" : "disabled"} aria-label="${esc(s.customer)} früher">↑</button><button type="button" data-tp="down" data-id="${t.id}" data-pos="${s.pos}" ${k < t.stops.length - 1 ? "" : "disabled"} aria-label="${esc(s.customer)} später">↓</button></div>` : ""}</li>`).join("") || `<li style="display:block" class="muted">Kein Auftrag auf dieser Tour.</li>`}</ol>
  ${t.failed.length ? `<p class="note">Nicht zugestellt: ${t.failed.map(f => `${esc(f.no)} ${esc(f.customer)} (${esc(f.note)})`).join("; ")}</p>` : ""}
  <div class="tp-foot">${t.state === "entwurf" ? b("release", "Freigeben", "primary") : ""}${t.state === "freigegeben" && edit && t.day <= D.today ? b("start", "Beladen und losfahren", "primary") : ""}
    ${edit ? b("driver", t.driver ? "Fahrer ändern" : "Fahrer eintragen") : ""}${edit && t.stops.length > 2 ? b("reorder", "Reihenfolge neu rechnen") : ""}<a class="btn small" href="/touren/${t.id}" target="_blank" rel="noopener">Tourenblatt</a>${t.state === "freigegeben" && edit ? b("unrelease", "Zurückziehen") : ""}${edit ? b("del", "Löschen", "danger") : ""}</div></section>`;
}

/* Skizze: Lage nach Breiten- und Längengrad, Strecken als gerade Linien */
function drawMap() {
  const box = V.root.querySelector(".tp-map"), D = V.D;
  if (!box) return;
  const W = Math.max(300, box.clientWidth), H = Math.round(Math.min(420, Math.max(260, W * .5))), pad = 44;
  const all = D.open.filter(o => o.lat != null && !o.later), stops = D.tours.flatMap(t => t.stops.filter(s => s.lat != null)), pts = [D.depot, ...(stops.length ? stops : all)]; // Ausschnitt nach den Touren
  const f = Math.cos(D.depot.lat * Math.PI / 180), xs = pts.map(p => p.lng * f), ys = pts.map(p => p.lat), cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const k = Math.min((W - 2 * pad) / Math.max(.05, Math.max(...xs) - Math.min(...xs)), (H - 2 * pad) / Math.max(.05, Math.max(...ys) - Math.min(...ys)));
  const open = all.filter(o => Math.abs(o.lng * f - cx) * k < W / 2 - 14 && Math.abs(o.lat - cy) * k < H / 2 - 14), outside = all.length - open.length;
  const taken = [], pos = p => { // gleiche Postleitzahl: Punkte nebeneinander statt übereinander
    let x = W / 2 + (p.lng * f - cx) * k, y = H / 2 - (p.lat - cy) * k; const X = x, Y = y;
    for (let i = 1; taken.some(q => Math.hypot(q[0] - x, q[1] - y) < 23) && i < 60; i++) { const a = i * 2.4, r = 9 * Math.sqrt(i) + 10; x = X + Math.cos(a) * r; y = Y + Math.sin(a) * r; }
    x = Math.min(W - 14, Math.max(14, x)); y = Math.min(H - 14, Math.max(14, y)); taken.push([x, y]); return [x, y];
  };
  const d0 = pos(D.depot), labels = [], names = new Set();
  const label = (txt, [x, y]) => {
    const w = txt.length * 6.6;
    for (const [lx, ly] of [[x + 16, y + 4], [x - 16 - w, y + 4], [x - w / 2, y + 27], [x - w / 2, y - 18]]) {
      const b = [lx, ly - 10, lx + w, ly + 3];
      if (b[0] < 2 || b[2] > W - 2 || b[1] < 2 || b[3] > H - 2 || labels.some(l => b[0] < l[2] && b[2] > l[0] && b[1] < l[3] && b[3] > l[1]) || taken.some(q => q[0] + 13 > b[0] && q[0] - 13 < b[2] && q[1] + 13 > b[1] && q[1] - 13 < b[3])) continue;
      labels.push(b); return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">${esc(txt)}</text>`;
    }
    return "";
  };
  const tours = D.tours.map((t, i) => ({ t, i, p: t.stops.filter(s => s.lat != null).map(s => ({ s, xy: pos(s) })) })), rest = open.map(o => ({ o, xy: pos(o) }));
  const dim = t => (V.hot && V.hot !== t.id ? " dim" : ""), xy = p => p.map(n => n.toFixed(1)).join(",");
  const ways = tours.map(({ t, i, p }) => (p.length ? `<polyline class="way${dim(t)}" style="stroke:${col(i)}" points="${[d0, ...p.map(q => q.xy), d0].map(xy).join(" ")}"/>` : "")).join("");
  const dots = tours.map(({ t, i, p }) => `<g class="${dim(t).trim()}">${p.map(({ s, xy: [x, y] }) => `<g><title>${esc(`${t.no}, Halt ${s.pos}: ${s.customer}, ${s.city}, ca. ${hm(s.arrive_min)} Uhr`)}</title><circle class="dot" style="stroke:${col(i)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="10.5"/><text class="n" x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}">${s.pos}</text></g>`).join("")}</g>`).join("");
  const grey = rest.map(({ o, xy: [x, y] }) => `<circle class="open" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8"><title>${esc(`${o.no}: ${o.customer}, ${o.city}, nicht eingeplant`)}</title></circle>`).join("");
  let txt = label(D.depot.name, d0);
  for (const { s, xy: p } of tours.flatMap(x => x.p)) if (s.city && !names.has(s.city)) { names.add(s.city); txt += label(s.city, p); }
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Skizze der Touren. Alle Halte stehen auch in den Listen darunter.">${ways}${grey}${dots}<rect class="depot" x="${(d0[0] - 9).toFixed(1)}" y="${(d0[1] - 9).toFixed(1)}" width="18" height="18" rx="4"><title>Start und Ziel: ${esc(D.depot.name)}</title></rect>${txt}</svg>
  <div class="tp-leg">${D.tours.map((t, i) => `<button type="button" data-tp="hot" data-id="${t.id}" aria-pressed="${V.hot === t.id}"><i style="background:${col(i)}"></i>${esc(t.no)}</button>`).join("")}<span>■ Lager</span>${rest.length ? "<span>gestrichelt: nicht eingeplant</span>" : ""}${outside ? `<span>${pl(outside, "offener Auftrag liegt", "offene Aufträge liegen")} außerhalb</span>` : ""}<small>Skizze, keine Straßenkarte</small></div>`;
}

/* ---------- Aktionen ---------- */
const drivers = () => `<datalist id="tp-drv">${V.D.drivers.map(d => `<option value="${esc(d.name)}">${d.away ? "an dem Tag nicht verfügbar" : ""}</option>`).join("")}</datalist>`;
const post = (path, body = {}) => V.ctx.api("POST", "/api/touren" + path, body);
async function act(path, body) { try { const r = await post(path, body); V.ctx.toast(r.message || "Gespeichert."); } catch (e) { V.ctx.toast(e.message); } await load(true); }

function planDialog() {
  const D = V.D, day = D.day, busy = D.tours.filter(t => t.state !== "entwurf").map(t => t.vehicle_id), free = D.vehicles.filter(v => !busy.includes(v.id));
  if (!free.length) { V.ctx.toast("Alle Fahrzeuge haben an diesem Tag schon eine freigegebene Tour."); return; }
  const drafts = D.tours.filter(t => t.state === "entwurf"), used = new Set(D.tours.filter(t => t.state !== "entwurf").map(t => t.driver.toLowerCase()));
  const drv = v => { const n = drafts.find(t => t.vehicle_id === v.id)?.driver || v.driver_name, a = D.drivers.find(d => d.name === n); if (!n || a?.away || used.has(n.toLowerCase())) return ""; used.add(n.toLowerCase()); return n; };
  V.ctx.dialog(`Touren planen für ${long(day)}`, "Das System verteilt alle offenen Lieferungen auf die gewählten Fahrzeuge",
    `<label class="fld">Früheste Abfahrt<input type="time" id="tp-s" value="${hm(D.start_min)}"></label><label class="fld">Spätestens zurück<input type="time" id="tp-e" value="${hm(D.end_min)}"></label>
     <div class="full tp">${free.map(v => `<div class="tp-car"><input type="checkbox" id="tp-v-${v.id}" checked aria-label="${esc(v.name)} einplanen"><label for="tp-v-${v.id}">${esc(v.name)}<small>${v.max_packages ? `Platz für ${v.max_packages} Packstücke` : "ohne Platzgrenze"}</small></label><input id="tp-d-${v.id}" list="tp-drv" value="${esc(drv(v))}" placeholder="Fahrer" aria-label="Fahrer für ${esc(v.name)}" autocomplete="off"></div>`).join("")}</div>${drivers()}
     ${drafts.length ? `<p class="note full">Die ${drafts.length === 1 ? "eine Tour im Entwurf wird" : drafts.length + " Touren im Entwurf werden"} ersetzt, auch Änderungen von Hand. Freigegebene Touren bleiben.</p>` : ""}`,
    async v => {
      const r = await post("/plan", { day, start: v("tp-s"), end: v("tp-e"), vehicles: free.filter(c => v("tp-v-" + c.id)).map(c => ({ id: c.id, driver: v("tp-d-" + c.id) })) });
      V.why[day] = Object.fromEntries(r.unplanned.map(u => [u.order_id, u.reason])); return r;
    }, "Touren berechnen");
}
function carDialog(v) {
  V.ctx.dialog(v ? `${esc(v.name)} ändern` : "Fahrzeug anlegen", "Mit üblichem Fahrer, der beim Planen vorgeschlagen wird",
    `<label class="fld">Name<input id="tp-n" value="${esc(v?.name || "")}" placeholder="z. B. Sprinter 1" autocomplete="off"></label><label class="fld">Kennzeichen<input id="tp-p" value="${esc(v?.plate || "")}" autocomplete="off"></label>
     <label class="fld">Platz für Packstücke<input id="tp-m" type="number" min="1" step="1" value="${v?.max_packages || ""}"></label><label class="fld">Fahrer<input id="tp-d" list="tp-drv" value="${esc(v?.driver_name || "")}" autocomplete="off"></label>${drivers()}
     <p class="note full" style="margin:0">Hat der Fahrer einen eigenen Zugang, bitte den Namen aus der Liste wählen. Dann sieht er seine Tour in der Handy-App. Ohne Angabe zum Platz wird die Menge nicht geprüft.</p>`,
    g => post("/vehicles" + (v ? "/" + v.id : ""), { name: g("tp-n"), plate: g("tp-p"), max_packages: g("tp-m"), driver: g("tp-d") }), "Speichern");
}
function carsDialog() {
  V.ctx.modal(`<header><div><h2>Fahrzeuge</h2><div class="muted" style="font-size:12.5px">Damit rechnet die Tourenplanung</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body">${V.D.vehicles.map(v => `<div class="drawer-row" style="align-items:center"><span>${esc(v.name)}${v.plate ? " · " + esc(v.plate) : ""}<br><small class="muted">${v.max_packages ? v.max_packages + " Packstücke" : "ohne Platzgrenze"}${v.driver_name ? " · " + esc(v.driver_name) : ""}</small></span><span class="row-actions"><button class="btn small" type="button" data-car="${v.id}">Ändern</button><button class="btn small danger" type="button" data-carx="${v.id}">Entfernen</button></span></div>`).join("")}</div>
  <footer><button class="btn" type="button" data-close>Fertig</button><button class="btn primary" type="button" id="tp-newcar">+ Fahrzeug</button></footer>`);
  $("#tp-newcar").addEventListener("click", () => carDialog());
  document.querySelectorAll("#modalRoot [data-car]").forEach(b => b.addEventListener("click", () => carDialog(V.D.vehicles.find(v => v.id === b.dataset.car))));
  document.querySelectorAll("#modalRoot [data-carx]").forEach(b => b.addEventListener("click", () => {
    const v = V.D.vehicles.find(x => x.id === b.dataset.carx);
    V.ctx.dialog(`${esc(v.name)} entfernen?`, "Bisherige Touren bleiben erhalten", `<p class="full" style="margin:0">Das Fahrzeug wird nicht mehr eingeplant.</p>`, () => post("/vehicles/" + v.id, { remove: true }), "Entfernen");
  }));
}
function times(ctx, id, name) {
  ctx.api("GET", "/api/touren/customers/" + id).then(p => ctx.dialog(`Lieferzeiten: ${esc(name)}`, "Gilt für alle künftigen Touren",
    `<label class="fld">Annahme ab<input type="time" id="tp-f" value="${p.from_min != null ? hm(p.from_min) : ""}"></label><label class="fld">Annahme bis<input type="time" id="tp-t" value="${p.to_min != null ? hm(p.to_min) : ""}"></label>
     <label class="fld">Dauer vor Ort in Minuten<input type="number" id="tp-u" min="1" max="240" step="1" value="${p.unload_min}"></label><div></div>
     <fieldset class="full fld" style="border:0;padding:0;margin:0 0 12px"><legend style="padding:0 0 6px">Keine Annahme am</legend><div class="tp-days">${DAYS.map(([d, t]) => `<label><input type="checkbox" id="tp-c${d}" ${p.closed_days.includes(d) ? "checked" : ""}> ${t}</label>`).join("")}</div></fieldset>`,
    v => ctx.api("POST", "/api/touren/customers/" + id, { from: v("tp-f"), to: v("tp-t"), unload: v("tp-u"), closed_days: DAYS.map(x => x[0]).filter(d => v("tp-c" + d)) }), "Speichern"), e => ctx.toast(e.message));
}
function moveDialog(id) {
  const D = V.D, from = D.tours.find(t => t.stops.some(s => s.orders.some(o => o.id === id))), o = from ? from.stops.flatMap(s => s.orders).find(x => x.id === id) : D.open.find(x => x.id === id);
  const to = D.tours.filter(t => t !== from && ["entwurf", "freigegeben"].includes(t.state) && !t.started_at);
  V.ctx.dialog(`${esc(o.no)} ${from ? "verschieben" : "auf eine Tour setzen"}`, "Reihenfolge und Zeiten werden danach neu gerechnet",
    `<label class="fld full">Ziel<select id="tp-to">${to.map(t => `<option value="${t.id}">${esc(t.no)} · ${esc(t.vehicle)}${t.driver ? " · " + esc(t.driver) : ""} (${t.packages}${t.max_packages ? " von " + t.max_packages : ""} Packstücke)</option>`).join("")}${from ? `<option value="">Von der Tour nehmen</option>` : ""}</select></label>`,
    v => post(`/orders/${id}/move`, { tour_id: v("tp-to") || null }), from ? "Verschieben" : "Einplanen");
}
async function startDialog(t) {
  let staff; try { staff = (await V.ctx.api("GET", "/api/lager")).staff.filter(s => s.active !== false); } catch (e) { return V.ctx.toast(e.message); }
  if (!staff.length) return V.ctx.toast("Lege zuerst unter „Lager & Versand“ eine Person im Lager-Team an.");
  const os = t.stops.slice().reverse().flatMap(s => s.orders.map(o => ({ ...o, customer: s.customer, pos: s.pos }))).filter(o => o.step !== "zugestellt");
  V.ctx.dialog(`${esc(t.no)}: beladen und losfahren`, `Bucht den Warenausgang für ${esc(t.driver)}. Zuerst einladen, was zuletzt ausgeliefert wird`,
    `<label class="fld full">Übergeben von<select id="tp-st"><option value="">Bitte wählen</option>${staff.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></label>
     <div class="full tp">${os.map(o => `<div class="tp-car"><input type="checkbox" id="tp-o-${o.id}" ${o.dn_no ? "checked" : "disabled"} aria-label="${esc(o.no)} geladen"><label for="tp-o-${o.id}">Halt ${o.pos} · ${esc(o.customer)}<small>${o.dn_no ? esc(o.dn_no) : esc(o.no) + ", noch nicht gepackt"}</small></label><input type="number" min="1" step="1" id="tp-k-${o.id}" ${o.dn_no ? "" : "disabled"} placeholder="gezählte Packstücke" aria-label="Gezählte Packstücke für ${esc(o.no)}"></div>`).join("")}</div>
     <p class="note full">Was nicht angehakt ist, geht zurück in die Planung.</p>`,
    v => post(`/tours/${t.id}/start`, { staff_id: v("tp-st"), orders: os.filter(o => v("tp-o-" + o.id)).map(o => ({ id: o.id, packages: +v("tp-k-" + o.id) })) }), "Übergabe buchen", true);
}
function onClick(e) {
  const b = e.target.closest("[data-tp]"); if (!b) return;
  const id = b.dataset.id, a = b.dataset.tp, D = V.D, t = D?.tours.find(x => x.id === id);
  if (["up", "down", "reorder", "release", "unrelease"].includes(a)) b.disabled = true;
  switch (a) {
    case "load": return load();
    case "prev": case "next": V.day = add(D.day, a === "prev" ? -1 : 1); return load();
    case "goto": V.day = id; return load();
    case "hot": V.hot = V.hot === id ? null : id; return drawMap();
    case "plan": return planDialog();
    case "cars": return D.vehicles.length ? carsDialog() : carDialog();
    case "car": return carDialog();
    case "copy": return V.ctx.copy(id);
    case "move": return moveDialog(id);
    case "times": { const o = D.open.find(x => x.customer_id === id); return times(V.ctx, id, o.customer); }
    case "wish": { const o = D.open.find(x => x.id === id); return V.ctx.dialog(`Wunschtermin für ${esc(o.no)}`, "Wird frühestens an diesem Tag eingeplant", `<label class="fld full">Liefern ab<input type="date" id="tp-w" value="${o.deliver_on || ""}"></label>`, v => post(`/orders/${id}/wish`, { deliver_on: v("tp-w") }), "Speichern"); }
    case "fail": return V.ctx.dialog("Nicht zugestellt", "Der Auftrag kommt zurück in die Planung", `<label class="fld full">Grund<input id="tp-r" maxlength="200" placeholder="z. B. Laden geschlossen"></label>`, v => post(`/orders/${id}/failed`, { note: v("tp-r") }), "Speichern");
    case "driver": return V.ctx.dialog(`Fahrer für ${esc(t.no)}`, esc(t.vehicle), `<label class="fld full">Fahrer<input id="tp-dr" list="tp-drv" value="${esc(t.driver)}" autocomplete="off"></label>${drivers()}`, v => post(`/tours/${id}/driver`, { driver: v("tp-dr") }), "Speichern");
    case "start": return startDialog(t);
    case "del": return V.ctx.dialog(`${esc(t.no)} löschen?`, "Die Aufträge werden wieder offen", `<p class="full" style="margin:0">${t.state === "freigegeben" ? "Der Fahrer bekommt eine Nachricht, dass die Tour gestrichen ist." : "Der Entwurf wird gelöscht."}</p>`, () => post(`/tours/${id}/delete`), "Tour löschen");
    case "up": return act(`/tours/${id}/shift`, { pos: b.dataset.pos, by: -1 });
    case "down": return act(`/tours/${id}/shift`, { pos: b.dataset.pos, by: 1 });
    case "reorder": case "release": case "unrelease": return act(`/tours/${id}/${a}`);
  }
}
let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (V?.root.isConnected && V.D) drawMap(); }, 150); });

window.CosTouren = { render, refresh, times };
})();
