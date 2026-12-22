/* Vermietete Regalplätze: Belegung, Mietverträge, Monatsmiete. Wird von app.js mit den gemeinsamen Helfern gestartet. */
window.CosRegal = function (H) {
"use strict";
const { $, esc, eur2, api, modal, closeModal, toast, showErr, dialog, refresh, render, state, isOwner } = H;
let RG = null;
const de = s => s ? s.split("-").reverse().join(".") : "";
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const start = (s, add = 0) => iso(+s.slice(0, 4), +s.slice(5, 7) - 1 + add, 1);
const end = (s, add = 0) => iso(+s.slice(0, 4), +s.slice(5, 7) + add, 0);
const plural = n => `${n} ${n === 1 ? "Platz" : "Plätze"}`;
const rental = id => RG.rentals.find(r => r.id === id);
const live = r => r.spaces.filter(s => s.state !== "beendet");
const monthly = r => r.spaces.filter(s => s.state === (r.state === "kommt" ? "kommt" : "läuft")).reduce((n, s) => n + s.price, 0);
const nw = c => `<span class="rg-nw">${esc(c)}</span>`;
const short = list => list.slice(0, 6).map(nw).join(", ") + (list.length > 6 ? ` und ${list.length - 6} weitere` : "");
const month = s => new Date(s).toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" });
const TILE = { frei: "frei", eigen: "eigene Ware", vermietet: "vermietet", reserviert: "reserviert" };

async function load() { RG = await api("GET", "/api/regal"); }
function view() {
  if (!RG) { load().then(render).catch(e => toast(e.message)); return `<div class="empty">Wird geladen …</div>`; }
  const L = RG.locations, n = k => L.filter(l => l.state === k).length;
  if (!L.length) return `<div class="card"><h2>Regalplätze anlegen</h2><p class="hint">Jeder Platz, den ihr vermieten wollt, bekommt ein Kürzel. Ganze Reihen gehen in einem Schritt.</p>${isOwner() ? `<button class="btn primary" type="button" data-rg="places">+ Plätze</button>` : ""}</div>`;
  const due = RG.rentals.filter(r => r.due.length);
  return `<div class="grid k4">
    <div class="card kpi"><div class="label">Vermietet</div><div class="val num">${n("vermietet")} von ${L.length}</div><div class="delta">${Math.round(n("vermietet") / L.length * 100)} % der Plätze${n("reserviert") ? `, ${n("reserviert")} reserviert` : ""}</div></div>
    <div class="card kpi"><div class="label">Frei zum Vermieten</div><div class="val num">${n("frei")}</div><div class="delta">heute, ohne eigene Ware</div></div>
    <div class="card kpi"><div class="label">Eigene Ware</div><div class="val num">${n("eigen")}</div><div class="delta">Plätze mit eigenem Bestand</div></div>
    <div class="card kpi"><div class="label">Mieteinnahmen im Monat</div><div class="val num">${eur2(RG.monthly)}</div><div class="delta">netto, laufende Verträge</div></div>
  </div>
  ${due.length ? `<div class="card"><div class="toolbar"><div><h2>Miete wartet auf Freigabe</h2><p class="hint" style="margin:0">Ausgerechnet ist alles. Die Rechnung entsteht erst mit deinem Klick.</p></div><div style="flex:1"></div>${isOwner() && due.length > 1 ? `<button class="btn small primary" type="button" data-rgbill="alle">Alle ${due.length} prüfen</button>` : ""}</div>
    <div class="decide">${due.map(r => `<div class="item"><div class="grow"><b>${esc(r.customer)}</b><span>${esc(r.no)} · ${esc([...new Set(r.due.map(x => x.month))].sort().map(month).join(", "))} · ${eur2(r.due_net)} netto</span></div>${isOwner() ? `<button class="btn small" type="button" data-rgbill="${r.id}">Prüfen</button>` : ""}</div>`).join("")}</div></div>` : ""}
  <div class="card"><div class="toolbar"><div><h2>Belegung heute</h2><p class="hint" style="margin:0">${isOwner() ? "Freien Platz anklicken zum Vermieten, vermieteten für den Vertrag" : "Vermieteten Platz anklicken für den Vertrag"}</p></div><div style="flex:1"></div>${isOwner() ? `<button class="btn small" type="button" data-rg="places">+ Plätze</button><button class="btn small primary" type="button" data-rg="new">+ Vermietung</button>` : ""}</div>
    <div class="rg-legend">${Object.entries(TILE).map(([k, t]) => `<span><i class="rg-dot ${k}"></i>${t}</span>`).join("")}</div>
    <div class="rg-map">${L.map(tile).join("")}</div></div>
  <div class="card"><h2>Mietverträge</h2><p class="hint">Wer welche Plätze hat und wie lange</p>
    <div class="tbl-wrap"><table><thead><tr><th>Vertrag</th><th>Mieter</th><th>Plätze</th><th>Laufzeit</th><th class="r">Miete im Monat</th><th>Stand</th></tr></thead><tbody>
    ${RG.rentals.map(r => { const s = r.state === "beendet" ? r.spaces : live(r), from = r.spaces.reduce((m, x) => x.start_date < m ? x.start_date : m, r.spaces[0].start_date);
      return `<tr class="click" data-rgopen="${r.id}" tabindex="0"><td class="num">${esc(r.no)}</td><td><b style="font-weight:500">${esc(r.customer)}</b>${r.goods ? `<br><span class="muted">${esc(r.goods)}</span>` : ""}</td><td>${s.length}<br><span class="muted">${short(s.map(x => x.code))}</span></td><td class="num">ab ${de(from)}${r.end_date ? `<br><span class="muted">bis ${de(r.end_date)}</span>` : ""}</td><td class="r num">${r.state === "beendet" ? "–" : eur2(monthly(r))}</td><td>${pill(r)}</td></tr>`; }).join("") || `<tr><td colspan="6" class="muted">Noch nichts vermietet.</td></tr>`}
    </tbody></table></div></div>`;
}
const pill = r => r.state === "beendet" ? `<span class="pill">beendet</span>` : r.state === "kommt" ? `<span class="pill blue">beginnt später</span>` : r.end_date ? `<span class="pill warn">endet ${de(r.end_date)}</span>` : `<span class="pill green">läuft</span>`;
function tile(l) {
  const extra = l.state === "vermietet" ? `${esc(l.customer)}${l.until ? `, bis ${de(l.until)}` : ""}` : l.state === "reserviert" ? `${esc(l.customer)}, ab ${de(l.from)}` : l.state === "eigen" && l.rental_id ? `eigene Ware, ab ${de(l.from)} vermietet` : TILE[l.state];
  const go = l.rental_id ? `data-rgopen="${l.rental_id}"` : l.state === "frei" && isOwner() ? `data-rgrent="${l.id}"` : "disabled";
  return `<button type="button" class="rg-tile ${l.state}" ${go} title="${esc(l.name)}"><b>${esc(l.code)}</b><span>${extra}</span>${l.own && l.state === "vermietet" ? `<em>eigene Ware liegt noch hier</em>` : ""}</button>`;
}

function placesDialog() {
  dialog("Regalplätze anlegen", "Eine ganze Reihe auf einmal",
    `<label class="fld">Kürzel beginnt mit<input id="rp-pre" value="A-" maxlength="14" autocomplete="off"></label><label class="fld">Beschreibung<input id="rp-name" placeholder="z. B. Halle A" autocomplete="off"></label>
     <label class="fld">Von Nummer<input id="rp-a" type="number" min="0" step="1" value="1"></label><label class="fld">Bis Nummer<input id="rp-b" type="number" min="0" step="1" value="20"></label>
     <p class="note full" id="rp-ex" style="margin:0" aria-live="polite"></p>`,
    v => api("POST", "/api/regal/locations", { prefix: v("rp-pre"), name: v("rp-name"), from: +v("rp-a"), to: +v("rp-b") }), "Anlegen");
  const ex = () => { const a = +$("#rp-a").value, b = +$("#rp-b").value, w = Math.max(2, String(b).length), c = i => $("#rp-pre").value.trim().toUpperCase() + String(i).padStart(w, "0"); $("#rp-ex").textContent = b >= a ? `Ergibt ${plural(b - a + 1)}: ${c(a)} bis ${c(b)}` : ""; };
  ["rp-pre", "rp-a", "rp-b"].forEach(i => $("#" + i).addEventListener("input", ex)); ex();
}

// Neuer Vertrag, oder weitere Plätze zu einem bestehenden (r)
function rentDialog(sel, r) {
  const people = state().customers.filter(c => !c.anonymized);
  if (!people.length) return toast("Lege zuerst den Mieter als Kunden an.");
  // Unbefristet vermietete Plätze stehen nicht zur Wahl, die übrigen zeigen, ab wann es geht
  const can = RG.locations.filter(l => l.state !== "vermietet" || (l.until && !l.next));
  if (!can.length) return toast("Es ist kein Platz frei. Lege zuerst weitere Plätze an.");
  const price = r ? live(r)[0]?.price : state().services.find(s => /regalplatz|stellplatz/i.test(s.name))?.price;
  const hint = l => l.state === "vermietet" ? `frei nach ${de(l.until)}` : l.state === "eigen" ? "eigene Ware" : l.state === "reserviert" ? `reserviert ab ${de(l.from)}` : "";
  dialog(r ? `Plätze zu ${esc(r.no)} hinzufügen` : "Regalplätze vermieten", r ? esc(r.customer) : "Die Miete wird je Kalendermonat im Voraus vorgeschlagen, angebrochene Monate nach Tagen",
    `${r ? "" : `<label class="fld full">Mieter<select id="rv-c"><option value="">Bitte wählen</option>${people.map(c => `<option value="${c.id}">${esc(c.name)} (${esc(c.no)})</option>`).join("")}</select></label>`}
     <fieldset class="rg-pick full"><legend>Plätze <span id="rv-n"></span></legend>${can.map(l => `<label><input type="checkbox" value="${l.id}" ${l.id === sel ? "checked" : ""}> <span>${esc(l.code)}${hint(l) ? `<small>${hint(l)}</small>` : ""}</span></label>`).join("")}</fieldset>
     <label class="fld">Miete je Platz und Monat, netto (€)<input id="rv-p" type="number" min="0" step="0.01" value="${price ?? ""}"></label>
     ${r ? "<div></div>" : `<label class="fld">Umsatzsteuer<select id="rv-vat"><option value="19">19 %</option><option value="0">steuerfrei (§ 4 Nr. 12 UStG)</option></select></label>`}
     <label class="fld">Mietbeginn<input id="rv-a" type="date" value="${RG.today}"></label>
     <label class="fld">Letzter Miettag (leer = unbefristet)<input id="rv-b" type="date"></label>
     <label class="fld">Abrechnen ab<input id="rv-f" type="date" value="${RG.today}"></label>
     ${r ? "<div></div>" : `<label class="fld">Kündigungsfrist<select id="rv-k">${[0, 1, 2, 3, 6, 12].map(n => `<option value="${n}" ${n === 1 ? "selected" : ""}>${n === 0 ? "keine" : n === 1 ? "1 Monat zum Monatsende" : `${n} Monate zum Monatsende`}</option>`).join("")}</select></label>
     <label class="fld full">Was lagert dort?<input id="rv-g" maxlength="200" autocomplete="off" placeholder="z. B. Trockenware auf Europaletten"></label>
     <label class="fld full">Notiz<input id="rv-note" maxlength="1000" autocomplete="off"></label>`}
     <p class="note full" style="margin:0">„Abrechnen ab“ ist für Verträge, die schon laufen: Monate davor gelten als bereits berechnet.${r ? "" : " Ob 19 % oder steuerfrei richtig ist, sagt euch das Steuerbüro."}</p>`,
    v => {
      const ids = [...document.querySelectorAll(".rg-pick input:checked")].map(x => x.value);
      if (!r && !v("rv-c")) throw new Error("Bitte den Mieter wählen.");
      const body = { location_ids: ids, price: v("rv-p"), start_date: v("rv-a"), end_date: v("rv-b"), bill_from: v("rv-f") };
      return r ? api("POST", `/api/regal/rentals/${r.id}/spaces`, body)
        : api("POST", "/api/regal/rentals", { ...body, customer_id: v("rv-c"), vat_rate: +v("rv-vat"), notice_months: +v("rv-k"), goods: v("rv-g"), note: v("rv-note") });
    }, r ? "Hinzufügen" : "Vertrag anlegen", true);
  const count = () => { $("#rv-n").textContent = `(${document.querySelectorAll(".rg-pick input:checked").length} gewählt)`; };
  $(".rg-pick").addEventListener("change", count); count();
  // Laufende Verträge: standardmäßig erst ab dem aktuellen Monat berechnen
  $("#rv-a").addEventListener("change", () => { const a = $("#rv-a").value; if (a) $("#rv-f").value = a > start(RG.today) ? a : start(RG.today); });
}

function openDialog(id) {
  const r = rental(id); if (!r) return;
  const row = (k, v) => v ? `<div class="drawer-row"><span>${k}</span><span>${v}</span></div>` : "";
  modal(`<header><div><h2>${esc(r.customer)}</h2><div class="muted">${esc(r.no)} · ${pill(r)}</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body">${row("Was lagert dort", esc(r.goods))}${row("Kündigungsfrist", r.notice_months ? `${r.notice_months} ${r.notice_months === 1 ? "Monat" : "Monate"} zum Monatsende` : "keine")}${row("Umsatzsteuer", r.vat_rate ? `${r.vat_rate} %` : "steuerfrei (§ 4 Nr. 12 UStG)")}${row("Notiz", esc(r.note))}${row("Offene Miete", r.due.length ? `${eur2(r.due_net)} netto, wartet auf Freigabe` : "")}
   <div class="tbl-wrap" style="margin:14px 0 0"><table><thead><tr><th>Platz</th><th>Von</th><th>Bis</th><th class="r">Im Monat</th><th>Berechnet bis</th></tr></thead><tbody>
   ${r.spaces.map(s => `<tr><td><b style="font-weight:500">${nw(s.code)}</b></td><td class="num">${de(s.start_date)}</td><td class="num">${s.end_date ? de(s.end_date) : "unbefristet"}</td><td class="r num">${eur2(s.price)}</td><td class="num">${s.billed_to ? `${de(s.billed_to)}<br><span class="muted">${esc(s.billed_no)}</span>` : "–"}</td></tr>`).join("")}</tbody></table></div>
  </div><footer>${isOwner() && live(r).length ? `<button class="btn" type="button" id="ro-end">Miete beenden</button><button class="btn" type="button" id="ro-add">+ Plätze</button>` : ""}${isOwner() && r.due.length ? `<button class="btn" type="button" id="ro-bill">Miete prüfen</button>` : ""}<button class="btn primary" type="button" data-close>Fertig</button></footer>`, true);
  $("#ro-end")?.addEventListener("click", () => endDialog(r));
  $("#ro-add")?.addEventListener("click", () => rentDialog(null, r));
  $("#ro-bill")?.addEventListener("click", () => billDialog([r]));
}

function endDialog(r) {
  dialog("Miete beenden", `${esc(r.customer)} · ${esc(r.no)}`,
    `<fieldset class="rg-pick full"><legend>Diese Plätze werden frei</legend>${live(r).map(s => `<label><input type="checkbox" value="${s.id}" checked> <span>${esc(s.code)}${s.end_date ? `<small>endet ${de(s.end_date)}</small>` : ""}</span></label>`).join("")}</fieldset>
     <label class="fld">Kündigung eingegangen am<input id="re-in" type="date" value="${RG.today}"></label>
     <label class="fld">Letzter Miettag<input id="re-end" type="date"></label>
     <p class="note full" style="margin:0">Vorgeschlagen nach der Kündigungsfrist (${r.notice_months ? `${r.notice_months} ${r.notice_months === 1 ? "Monat" : "Monate"} zum Monatsende` : "keine"}). Ihr könnt einen anderen Tag vereinbaren. Leer lassen nimmt eine Kündigung zurück.</p>`,
    v => api("POST", `/api/regal/rentals/${r.id}/end`, { space_ids: [...document.querySelectorAll(".rg-pick input:checked")].map(x => x.value), end_date: v("re-end") }), "Speichern");
  const calc = () => { const d = $("#re-in").value; if (d) $("#re-end").value = r.notice_months ? end(d, r.notice_months) : d; };
  $("#re-in").addEventListener("change", calc); calc();
}

// Vor der Rechnung zeigen, was berechnet wird
function billDialog(list) {
  const total = list.reduce((n, r) => n + r.due_net, 0);
  modal(`<header><div><h2>${list.length === 1 ? `Miete für ${esc(list[0].customer)}` : `Miete für ${list.length} Mieter`}</h2><div class="muted" style="font-size:12.5px">${eur2(total)} netto, zuzüglich Umsatzsteuer</div></div><button class="btn small x" type="button" data-close>Schließen</button></header>
  <div class="body"><p class="err" id="rb-err" role="alert" hidden></p>${list.map(r => `<div class="plan"><b>${esc(r.customer)} · ${esc(r.no)}</b><ul class="lots">${r.due.map(x => `<li>${esc(x.code)}: ${x.days === x.of ? esc(month(x.month)) : `${de(x.from)} bis ${de(x.to)} (${x.days} von ${x.of} Tagen)`} · ${eur2(x.price)}</li>`).join("")}</ul></div>`).join("")}
  <p class="note">${state().company.is_demo ? "In der Beispielfirma werden keine E-Mails verschickt." : state().mail ? "Mieter mit E-Mail-Adresse bekommen die Rechnung sofort zugeschickt." : "Die Rechnung liegt danach im Postausgang, weil noch kein Mailserver eingerichtet ist."}</p></div>
  <footer><button class="btn" type="button" data-close>Abbrechen</button><button class="btn primary" type="button" id="rb-go">${list.length === 1 ? "Rechnung erstellen" : `${list.length} Rechnungen erstellen`}</button></footer>`);
  $("#rb-go").addEventListener("click", async ev => {
    ev.target.disabled = true;
    const bad = []; let msg = "", n = 0;
    for (const r of list) try { msg = (await api("POST", `/api/regal/rentals/${r.id}/bill`)).message; n++; } catch (e) { bad.push(e.message); }
    await refresh();
    if (bad.length) { showErr("#rb-err", `${n ? `${n} erstellt. ` : ""}${bad.join(" ")}`); return; }
    closeModal(); toast(n === 1 ? msg : `${n} Mietrechnungen sind erstellt.`);
  });
}

document.addEventListener("click", async e => {
  const b = e.target.closest("[data-rg],[data-rgbill],[data-rgopen],[data-rgrent]"); if (!b) return;
  const d = b.dataset;
  if (!RG) try { await load(); } catch (err) { return toast(err.message); }
  if (d.rg === "places") placesDialog();
  else if (d.rg === "new") rentDialog();
  else if (d.rgrent) rentDialog(d.rgrent);
  else if (d.rgopen) openDialog(d.rgopen);
  else { const list = RG.rentals.filter(r => r.due.length && (d.rgbill === "alle" || r.id === d.rgbill)); if (list.length) billDialog(list); else { toast("Diese Miete ist schon berechnet."); refresh(); } }
});
return { view, load, reset() { RG = null; } };
};
