'use strict';
// Serverseitig erzeugte Seiten: Beleg zum Drucken/PDF und öffentliches Anfrageformular.
const { eur, fmtD } = require('./ops');

const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const num = n => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 });

function renderDocument(co, d, cu) {
  const title = `${d.type} ${d.no}`;
  const addrCo = [co.street, [co.zip, co.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const isInvoice = d.type === 'Rechnung';
  const missing = [];
  if (isInvoice) {
    if (!co.street || !co.zip || !co.city) missing.push('Anschrift der Firma');
    if (!co.tax_no && !co.vat_id) missing.push('Steuernummer oder USt-IdNr.');
    if (!cu.street && !cu.city) missing.push('Anschrift des Kunden');
  }
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – ${esc(co.name)}</title><link rel="stylesheet" href="/print.css"></head><body>
<div class="bar noprint"><a href="/#belege">← Zurück</a><button type="button" id="printBtn">Drucken oder als PDF sichern</button></div>
${missing.length ? `<div class="warn noprint"><b>Für eine gültige Rechnung fehlt noch:</b> ${esc(missing.join(', '))}. Bitte unter Einstellungen bzw. beim Kunden ergänzen.</div>` : ''}
${co.is_demo ? '<div class="warn noprint">Beispielfirma mit erfundenen Daten.</div>' : ''}
<main class="sheet">
  <header><div class="from"><b>${esc(co.name)}</b><span>${esc(addrCo)}</span><span>${esc([co.phone, co.email].filter(Boolean).join(' · '))}</span></div></header>
  <section class="addr"><small>${esc(co.name)} · ${esc(addrCo)}</small><div>${esc(cu.name)}${cu.contact && cu.contact !== cu.name ? `<br>${esc(cu.contact)}` : ''}${cu.street ? `<br>${esc(cu.street)}` : ''}${cu.zip || cu.city ? `<br>${esc([cu.zip, cu.city].filter(Boolean).join(' '))}` : ''}</div></section>
  <section class="meta"><h1>${esc(title)}</h1><table>
    <tr><td>Datum</td><td>${fmtD(d.date)}</td></tr>
    <tr><td>Kundennummer</td><td>${esc(cu.no)}</td></tr>
    ${isInvoice ? `<tr><td>Leistungsdatum</td><td>${fmtD(d.date)}</td></tr><tr><td>Fällig bis</td><td>${fmtD(d.due)}</td></tr>` : ''}
    ${d.from_no ? `<tr><td>Bezug</td><td>${esc(d.from_no)}</td></tr>` : ''}
  </table></section>
  <table class="items"><thead><tr><th>Pos.</th><th>Leistung</th><th class="r">Menge</th><th class="r">Einzelpreis</th><th class="r">Betrag</th></tr></thead>
  <tbody><tr><td>1</td><td>${esc(d.service)}</td><td class="r">${num(d.qty)} ${esc(d.unit)}</td><td class="r">${eur(d.price)}</td><td class="r">${eur(d.amount)}</td></tr></tbody>
  <tfoot>
    <tr><td colspan="4" class="r">Nettobetrag</td><td class="r">${eur(d.amount)}</td></tr>
    ${Number(d.vat_rate) > 0 ? `<tr><td colspan="4" class="r">Umsatzsteuer ${num(d.vat_rate)} %</td><td class="r">${eur(d.vat)}</td></tr>` : ''}
    <tr class="sum"><td colspan="4" class="r">Gesamtbetrag</td><td class="r">${eur(d.gross)}</td></tr>
  </tfoot></table>
  ${co.small_business ? '<p>Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.</p>' : ''}
  ${isInvoice ? `<p>Bitte überweisen Sie den Gesamtbetrag bis zum ${fmtD(d.due)}${co.iban ? ` auf das unten genannte Konto` : ''}. Verwendungszweck: ${esc(d.no)}.</p>` : ''}
  ${d.type === 'Angebot' ? '<p>Dieses Angebot ist 30 Tage gültig. Wir freuen uns auf Ihren Auftrag.</p>' : ''}
  ${d.type === 'Auftrag' ? '<p>Vielen Dank für Ihren Auftrag. Hiermit bestätigen wir die oben genannte Leistung.</p>' : ''}
  ${d.status === 'storniert' ? '<p class="storno">Diese Rechnung wurde storniert.</p>' : ''}
  <footer>
    <div>${esc(co.name)}<br>${esc(addrCo)}</div>
    <div>${co.tax_no ? `Steuernummer ${esc(co.tax_no)}<br>` : ''}${co.vat_id ? `USt-IdNr. ${esc(co.vat_id)}` : ''}</div>
    <div>${co.iban ? `IBAN ${esc(co.iban)}<br>` : ''}${esc(co.bank)}</div>
  </footer>
</main><script src="/print.js"></script></body></html>`;
}

function renderPublicForm(co, services, PRESETS) {
  const hero = co.website_hero || PRESETS[co.preset]?.hero || '';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Anfrage an ${esc(co.name)}</title><link rel="stylesheet" href="/form.css"></head><body>
<main class="wrap" data-key="${esc(co.public_key)}">
  ${co.is_demo ? '<div class="demo">Beispielfirma: Anfragen landen nur in der Beispielfirma.</div>' : ''}
  <p class="co">${esc(co.name)}${co.city ? ' · ' + esc(co.city) : ''}</p>
  <h1>${esc(hero)}</h1>
  <p class="lead">Schreiben Sie uns kurz, worum es geht. Wir melden uns schnell bei Ihnen.</p>
  <form id="f" novalidate>
    <label>Name<input name="name" autocomplete="name" required maxlength="200"></label>
    <div class="row"><label>E-Mail<input name="email" type="email" autocomplete="email" maxlength="200"></label>
    <label>Telefon<input name="phone" type="tel" autocomplete="tel" maxlength="60"></label></div>
    <label>Ort<input name="city" autocomplete="address-level2" maxlength="120"></label>
    ${services.length ? `<label>Worum geht es?<select name="serviceId"><option value="">Bitte wählen</option>${services.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <label>Nachricht<textarea name="message" rows="4" maxlength="2000"></textarea></label>
    <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
    <label class="check"><input type="checkbox" name="consent"> Ich bin einverstanden, dass ${esc(co.name)} meine Angaben zur Bearbeitung meiner Anfrage speichert und mich kontaktiert. Ich kann das jederzeit widerrufen.</label>
    <button type="submit">Anfrage senden</button>
    <p class="msg" id="msg" role="status"></p>
  </form>
</main><script src="/form.js"></script></body></html>`;
}

// ---------- Lager-Belege ----------
const fmtDT = d => d ? new Date(d).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) + ' Uhr' : '–';
const qtyTxt = (a, base) => a.per_unit > 1 ? `${base / a.per_unit} ${a.unit === 'Karton' ? (base / a.per_unit === 1 ? 'Karton' : 'Kartons') : a.unit} · ${base} ${a.base_unit}` : `${base} ${a.base_unit}`;
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0];

function sheet(co, title, body, { addr = '', meta = [], back = '/#lager', note = '' } = {}) {
  const addrCo = [co.street, [co.zip, co.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – ${esc(co.name)}</title><link rel="stylesheet" href="/print.css"></head><body>
<div class="bar noprint"><a href="${back}">← Zurück</a><button type="button" id="printBtn">Drucken oder als PDF sichern</button></div>
${co.is_demo ? '<div class="warn noprint">Musterfirma mit erfundenen Daten.</div>' : ''}
<main class="sheet">
  <header><div class="from"><b>${esc(co.name)}</b><span>${esc(addrCo)}</span><span>${esc([co.phone, co.email].filter(Boolean).join(' · '))}</span></div></header>
  ${addr ? `<section class="addr"><small>${esc(co.name)} · ${esc(addrCo)}</small><div>${addr}</div></section>` : '<div style="height:10mm"></div>'}
  <section class="meta"><h1>${esc(title)}</h1><table>${meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</table></section>
  ${body}
  ${note}
  <footer><div>${esc(co.name)}<br>${esc(addrCo)}</div><div></div><div></div></footer>
</main><script src="/print.js"></script></body></html>`;
}

async function renderWarehouseDoc(db, co, kind, id) {
  const W = (sql, args) => one(db, sql, [...args]);
  if (kind === 'we') {
    const r = await W('SELECT * FROM receipts WHERE id=$1 AND company_id=$2', [id, co.id]); if (!r) return null;
    const [a, po, loc, st] = await Promise.all([
      W('SELECT * FROM articles WHERE id=$1', [r.article_id]), W('SELECT * FROM purchase_orders WHERE id=$1', [r.po_id]),
      W('SELECT * FROM locations WHERE id=$1', [r.location_id]), W('SELECT * FROM staff WHERE id=$1', [r.staff_id])]);
    return sheet(co, `Wareneingang ${r.no}`, `<table class="items"><thead><tr><th>Artikel</th><th>Charge / MHD</th><th>Lagerplatz</th><th class="r">Menge</th></tr></thead>
      <tbody><tr><td>${esc(a.sku)} · ${esc(a.name)}</td><td>${esc(r.batch || '–')}${r.best_before ? `<br>MHD ${fmtD(r.best_before)}` : ''}</td><td>${esc(loc.code)} · ${esc(loc.name)}</td><td class="r">${esc(qtyTxt(a, r.qty_base))}</td></tr></tbody></table>
      ${r.qty_units !== po.qty_units ? `<p><b>Abweichung:</b> bestellt ${po.qty_units}, gezählt ${r.qty_units}.</p>` : `<p>Menge vollständig wie bestellt.</p>`}${r.note ? `<p>${esc(r.note)}</p>` : ''}`,
    { meta: [['Gebucht', fmtDT(r.created_at)], ['Einkaufsbestellung', esc(po.no)], ['Lieferant', esc(po.supplier)], ['Beleg des Lieferanten', esc(r.supplier_doc || '–')], ['Angenommen von', esc(st ? st.name : '–')]] });
  }
  if (kind === 'pl') {
    const p = await W('SELECT * FROM picks WHERE id=$1 AND company_id=$2', [id, co.id]); if (!p) return null;
    const [a, d, f, t, st] = await Promise.all([W('SELECT * FROM articles WHERE id=$1', [p.article_id]), W('SELECT * FROM documents WHERE id=$1', [p.order_id]),
      W('SELECT * FROM locations WHERE id=$1', [p.from_loc]), W('SELECT * FROM locations WHERE id=$1', [p.to_loc]), W('SELECT * FROM staff WHERE id=$1', [p.picker_id])]);
    const cu = await W('SELECT * FROM customers WHERE id=$1', [d.customer_id]);
    return sheet(co, `Entnahmeauftrag ${p.no}`, `<table class="items"><thead><tr><th>Artikel</th><th>Charge / MHD</th><th>Von</th><th>Nach</th><th class="r">Menge</th></tr></thead>
      <tbody><tr><td>${esc(a.sku)} · ${esc(a.name)}</td><td>${esc(p.batch || '–')}${p.best_before ? `<br>MHD ${fmtD(p.best_before)}` : ''}</td><td>${esc(f.code)}</td><td>${esc(t.code)}</td><td class="r">${esc(qtyTxt(a, p.qty_base))}</td></tr></tbody></table>`,
    { meta: [['Kundenauftrag', esc(d.no)], ['Kunde', esc(cu.name)], ['Angelegt', fmtDT(p.created_at)], ['Status', p.status === 'offen' ? 'offen, Ware reserviert' : `gepackt von ${esc(st ? st.name : '–')}, ${fmtDT(p.picked_at)}`]] });
  }
  const dn = await W('SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2', [id, co.id]); if (!dn) return null;
  const [p, d, st, hb] = await Promise.all([W('SELECT * FROM picks WHERE id=$1', [dn.pick_id]), W('SELECT * FROM documents WHERE id=$1', [dn.order_id]),
    W('SELECT * FROM staff WHERE id=$1', [dn.staff_id]), W('SELECT * FROM staff WHERE id=$1', [dn.handed_by])]);
  const [a, cu, to] = await Promise.all([W('SELECT * FROM articles WHERE id=$1', [p.article_id]), W('SELECT * FROM customers WHERE id=$1', [d.customer_id]), W('SELECT * FROM locations WHERE id=$1', [p.to_loc])]);
  const shipLines = dn.ship_to.split('\n').map(esc);
  if (kind === 'ls') {
    const addr = `${shipLines[0] || ''}${dn.ship_hint ? `<br>${esc(dn.ship_hint)}` : ''}${shipLines.slice(1).map(l => `<br>${l}`).join('')}`;
    return sheet(co, `Lieferschein ${dn.no}`, `<table class="items"><thead><tr><th>Pos.</th><th>Artikel</th><th>Charge / MHD</th><th class="r" style="text-align:right">Menge</th></tr></thead>
      <tbody><tr><td>1</td><td>${esc(a.sku)} · ${esc(a.name)}${a.per_unit > 1 ? `<br><span style="color:#5b6472">${dn.qty_units} ${esc(a.unit === 'Karton' ? 'Kartons' : a.unit)} zu je ${a.per_unit} ${esc(a.base_unit)}</span>` : ''}</td><td>${esc(p.batch || '–')}${p.best_before ? `<br>MHD ${fmtD(p.best_before)}` : ''}</td><td class="r">${esc(qtyTxt(a, dn.qty_base))}</td></tr></tbody></table>
      ${dn.ship_hint ? `<p>Lieferhinweis: ${esc(dn.ship_hint)}</p>` : ''}
      <div style="display:flex;gap:16mm;margin-top:18mm"><div style="flex:1;border-top:1px solid #14171c;padding-top:4px;font-size:11.5px">Ware vollständig und unbeschädigt erhalten · Datum, Name</div><div style="flex:1;border-top:1px solid #14171c;padding-top:4px;font-size:11.5px">Unterschrift Empfänger</div></div>`,
    { addr, meta: [['Belegdatum', fmtD(dn.created_at)], ['Kundennummer', esc(cu.no)], ['Kundenauftrag', esc(d.no)], ['Packstücke', `${dn.packages}`], ['Erstellt von', esc(st ? st.name : '–')]], back: '/#lager' });
  }
  // wa: Abholnachweis (intern)
  if (!dn.handed_at) return sheet(co, `Abholnachweis zu ${dn.no}`, '<p>Die Ware ist noch nicht an einen Fahrer übergeben.</p>', {});
  const stock = await db.query(`SELECT l.code, l.name, COALESCE(SUM(CASE WHEN m.to_loc=l.id THEN m.qty_base WHEN m.from_loc=l.id THEN -m.qty_base END),0)::int AS q
      FROM locations l LEFT JOIN stock_moves m ON (m.to_loc=l.id OR m.from_loc=l.id) AND m.article_id=$2 WHERE l.company_id=$1 GROUP BY l.id ORDER BY l.kind, l.code`, [co.id, a.id]);
  const total = stock.rows.reduce((x, r) => x + r.q, 0);
  return sheet(co, `Abholnachweis Tour ${dn.tour}`, `<table class="items"><tbody>
      <tr><td>Kundenauftrag</td><td>${esc(d.no)} · ${esc(cu.name)}</td></tr><tr><td>Lieferschein</td><td>${esc(dn.no)}</td></tr>
      <tr><td>Ziel</td><td>${shipLines.slice(1).join(', ')}${dn.ship_hint ? ' · ' + esc(dn.ship_hint) : ''}</td></tr>
      <tr><td>Übergeben</td><td>${dn.packages} Versandstücke (${esc(qtyTxt(a, dn.qty_base))} ${esc(a.sku)}) von ${esc(to.code)}</td></tr>
      <tr><td>Übergeben von</td><td>${esc(hb ? `${hb.name}${hb.role ? ' · ' + hb.role : ''}` : '–')}</td></tr>
      <tr><td>Abgeholt von</td><td>${esc(dn.driver)}${dn.carrier ? ' · ' + esc(dn.carrier) : ''}</td></tr>
      <tr><td>Abholzeit</td><td>${fmtDT(dn.handed_at)}</td></tr>
      <tr><td>Status</td><td>${dn.delivered_at ? `zugestellt ${fmtDT(dn.delivered_at)}, angenommen von ${esc(dn.received_by)}` : 'dem Fahrer übergeben, unterwegs'}</td></tr></tbody></table>
      <h3 style="margin:8mm 0 2mm;font-size:14px">Bestand ${esc(a.sku)} nach dieser Übergabe</h3>
      <table class="items"><tbody>${stock.rows.map(r => `<tr><td>${esc(r.code)} · ${esc(r.name)}</td><td class="r">${esc(qtyTxt(a, r.q))}</td></tr>`).join('')}<tr class="sum"><td>Gesamt im Haus</td><td class="r">${esc(qtyTxt(a, total))}</td></tr></tbody></table>
      ${dn.delivered_at ? '' : '<p style="color:#5b6472">„Zugestellt“ gilt erst mit Empfangsbestätigung (Empfänger und Zeit).</p>'}`,
    { meta: [['Interner Beleg', 'nicht für den Kunden'], ['Tour', esc(dn.tour)]] });
}

module.exports = { renderWarehouseDoc, renderDocument, renderPublicForm, esc };
