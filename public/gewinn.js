/* Gewinn-Auswertung: Rangliste nach Kunden und Produkten, Einkaufspreise. Nur der Inhaber bekommt diese Daten vom Server. */
window.CosGewinn = (function () {
"use strict";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = n => (+n || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const pct = n => (n === null ? "–" : n.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " %");
const fmtD = s => s.split("-").reverse().join(".");
const plain = n => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false });
const PERIODS = [["monat", "Dieser Monat"], ["vormonat", "Letzter Monat"], ["12monate", "12 Monate"], ["jahr", "Dieses Jahr"], ["vorjahr", "Letztes Jahr"], ["alles", "Alles"]];
const TOP = 10;

let root, ctx, data, period = "12monate", open, all, typed, day;
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

function render(el, c) {
  root = el; ctx = c; data = null; open = new Set(); all = new Set(); typed = new Map(); day = today();
  root.innerHTML = `<div class="card muted">Wird geladen …</div>`;
  root.addEventListener("click", click);
  root.addEventListener("input", input);
  root.addEventListener("change", e => { if (e.target.id === "gw-day") day = e.target.value; });
  load();
}
async function load() {
  const el = root, p = period;
  try { const d = await ctx.api("GET", `/api/gewinn?zeitraum=${p}`); if (el === root && p === period) { data = d; draw(); } }
  catch (e) { if (el === root) el.innerHTML = `<div class="card"><p class="err" role="alert">${esc(e.message)}</p></div>`; }
}

function draw() {
  const t = data.total;
  root.innerHTML = `
  <div class="toolbar gw-top"><div class="tabs" role="group" aria-label="Zeitraum">${PERIODS.map(([k, n]) => `<button type="button" data-period="${k}" class="${k === period ? "on" : ""}" aria-pressed="${k === period}">${n}</button>`).join("")}</div></div>
  <div class="grid k4">
    <div class="card kpi"><div class="label">Umsatz (netto)</div><div class="val num">${eur(t.revenue)}</div><div class="delta">gestellte Rechnungen abzüglich Stornos</div></div>
    <div class="card kpi"><div class="label">Einkaufskosten</div><div class="val num">${t.profit === null ? "–" : eur(t.cost + t.loss)}</div><div class="delta">${t.loss ? `davon ${eur(t.loss)} Bruch und Fehlmenge` : "Einkaufspreis der verkauften Menge"}</div></div>
    <div class="card kpi"><div class="label">Rohgewinn</div><div class="val num">${t.profit === null ? "–" : eur(t.profit)}</div><div class="delta">vor Löhnen, Miete und Fracht</div></div>
    <div class="card kpi"><div class="label">Marge</div><div class="val num">${pct(t.margin)}</div><div class="delta">Rohgewinn vom Umsatz</div></div>
  </div>
  ${t.complete ? "" : `<div class="banner"><b>Einkaufspreise fehlen.</b> Für ${eur(t.unknown)} Umsatz ist kein Einkaufspreis eingetragen. Dieser Teil fehlt in Kosten, Rohgewinn und Marge. <button class="btn small primary" type="button" data-goto>Preise eintragen</button></div>`}
  ${list("customers", "Kunden", "Wer am meisten Gewinn bringt", "kunden")}
  ${list("items", "Produkte und Leistungen", "Was am meisten Gewinn bringt", "produkte")}
  ${priceCard()}`;
  count();
}

function cells(r, max) {
  const w = r.profit === null || !max ? 0 : Math.abs(r.profit) / max * 100;
  return `<td class="r num">${eur(r.revenue)}</td>
  <td class="r num">${r.profit === null ? `<span class="pill warn">Preis fehlt</span>` : `${eur(r.profit)}${r.complete ? "" : ` <span class="pill warn" title="Für ${eur(r.unknown)} Umsatz fehlt der Einkaufspreis">unvollständig</span>`}`}</td>
  <td class="gw-barc">${w ? `<div class="gw-bar${r.profit < 0 ? " neg" : ""}" aria-hidden="true"><i style="width:${Math.max(w, 1)}%"></i></div>` : ""}</td>
  <td class="r num">${pct(r.margin)}</td>`;
}
function list(key, title, hint, csv) {
  const rows = data[key], shown = all.has(key) ? rows : rows.slice(0, TOP), max = Math.max(0, ...rows.map(r => Math.abs(r.profit || 0)));
  const body = shown.map((r, i) => {
    const id = `${key}:${r.id}`, on = open.has(id);
    return `<tr class="click" data-open="${esc(id)}"><td class="muted num gw-no">${i + 1}</td><td><button class="gw-name" type="button" aria-expanded="${on}">${esc(r.name)}</button></td>${cells(r, max)}</tr>
    ${on ? r.parts.map(p => `<tr class="gw-part"><td class="gw-no"></td><td>${esc(p.name)}</td>${cells(p, max)}</tr>`).join("") : ""}`;
  }).join("");
  return `<div class="card"><div class="toolbar"><div style="flex:1"><h2>${title}</h2><p class="hint" style="margin:0">${hint}. Zeile anklicken für Einzelheiten</p></div>${rows.length ? `<a class="btn small" href="/api/gewinn.csv?art=${csv}&zeitraum=${period}" download>Als Tabelle laden</a>` : ""}</div>
  ${rows.length ? `<div class="tbl-wrap"><table class="gw-table"><thead><tr><th class="gw-no"></th><th>${key === "customers" ? "Kunde" : "Produkt"}</th><th class="r">Umsatz</th><th class="r">Rohgewinn</th><th class="gw-barc"></th><th class="r">Marge</th></tr></thead><tbody>${body}</tbody></table></div>
  ${rows.length > TOP ? `<p style="margin:12px 0 0"><button class="btn small" type="button" data-all="${key}">${all.has(key) ? "Nur die ersten " + TOP : `Alle ${rows.length} zeigen`}</button></p>` : ""}`
    : `<div class="empty">In diesem Zeitraum gibt es keine Rechnungen.</div>`}</div>`;
}

const keyOf = p => p.article_id || `s:${p.service}`;
function priceCard() {
  const rows = [...data.prices].sort((a, b) => (a.cost !== null) - (b.cost !== null)); // fehlende zuerst
  return `<div class="card" id="gw-prices"><h2>Einkaufspreise</h2>
  <p class="hint">Netto je Verkaufseinheit. Bei Leistungen ohne Ware die direkten Kosten, sonst 0. Vor dem ersten eingetragenen Preis rechnet das System mit diesem ersten Preis.</p>
  ${rows.length ? `<div class="tbl-wrap"><table class="gw-prices"><thead><tr><th>Artikel oder Leistung</th><th>Einheit</th><th class="r">Verkaufspreis</th><th class="r">Einkaufspreis</th><th>Verlauf</th></tr></thead><tbody>
  ${rows.map(p => { const k = keyOf(p); return `<tr><td>${esc(p.name)}</td><td class="muted">${esc(p.unit)}</td><td class="r num">${p.sale === null ? "–" : eur(p.sale)}</td>
    <td class="r"><input class="gw-in num" inputmode="decimal" data-price="${esc(k)}" aria-label="Einkaufspreis ${esc(p.name)}" placeholder="fehlt" value="${esc(typed.has(k) ? typed.get(k) : p.cost === null ? "" : plain(p.cost))}"> €</td>
    <td class="gw-hist">${p.history.map(h => `<span class="pill num">ab ${fmtD(h.valid_from)}: ${plain(h.price)} €<button type="button" data-del="${h.id}" aria-label="Preis ab ${fmtD(h.valid_from)} für ${esc(p.name)} löschen">×</button></span>`).join(" ")}</td></tr>`; }).join("")}
  </tbody></table></div>
  <div class="gw-save"><label>Gilt ab <input type="date" id="gw-day" value="${esc(day)}"></label><button class="btn primary" type="button" data-save disabled>Speichern</button><span class="muted" id="gw-count" role="status"></span></div>
  <p class="err" id="gw-err" role="alert" hidden></p>`
    : `<div class="empty">Lege zuerst Artikel im Lager oder Leistungen unter „Firma & Preise“ an.</div>`}</div>`;
}
function count() {
  const b = root.querySelector("[data-save]"); if (!b) return;
  b.disabled = !typed.size;
  root.querySelector("#gw-count").textContent = typed.size ? `${typed.size === 1 ? "1 Preis" : typed.size + " Preise"} geändert, noch nicht gespeichert` : "";
}
function input(e) {
  const k = e.target.dataset.price; if (k === undefined) return;
  const p = data.prices.find(x => keyOf(x) === k), v = e.target.value.trim();
  if (v === (p.cost === null ? "" : plain(p.cost))) typed.delete(k); else typed.set(k, v);
  count();
}
async function save(btn) {
  const err = root.querySelector("#gw-err"); err.hidden = true; btn.disabled = true;
  try {
    const list = [...typed].map(([k, price]) => { const p = data.prices.find(x => keyOf(x) === k); return { article_id: p.article_id, service: p.service, price }; });
    if (list.some(x => x.price === "")) throw new Error("Ein Preis ist leer. Zum Entfernen bitte im Verlauf auf × klicken.");
    const r = await ctx.api("PUT", "/api/gewinn/preise", { valid_from: day, prices: list });
    typed.clear(); ctx.toast(r.message); await load();
  } catch (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; }
}
async function click(e) {
  const t = e.target, at = a => t.closest(`[data-${a}]`);
  let b;
  if ((b = at("period"))) { period = b.dataset.period; open.clear(); draw(); return load(); }
  if (at("goto")) return root.querySelector("#gw-prices").scrollIntoView({ behavior: "smooth" });
  if ((b = at("all"))) { const k = b.dataset.all; all.has(k) ? all.delete(k) : all.add(k); return draw(); }
  if ((b = at("open"))) {
    const id = b.dataset.open; open.has(id) ? open.delete(id) : open.add(id); draw();
    return root.querySelector(`[data-open="${CSS.escape(id)}"] button`)?.focus({ preventScroll: true });
  }
  if ((b = at("save"))) return save(b);
  if ((b = at("del"))) {
    b.disabled = true;
    try { ctx.toast((await ctx.api("DELETE", `/api/gewinn/preise/${b.dataset.del}`)).message); await load(); } catch (x) { ctx.toast(x.message); b.disabled = false; }
  }
}
return { render };
})();
