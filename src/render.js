'use strict';
// Serverseitig erzeugte Seiten: Beleg zum Drucken/PDF und öffentliches Anfrageformular.
const { eur, fmtD, taxes, invoiceGaps } = require('./ops');
const M = require('./mahnung');

const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const words = s => String(s).split(' ').map(w => `<span>${esc(w)}</span>`).join(' '); // Belegnummern nicht am Bindestrich trennen
const unitTxt = (unit, n) => unit === 'Karton' && Number(n) !== 1 ? 'Kartons' : unit;
const num = n => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 });

// Positionen eines Belegs. Ältere Belege ohne Positionen zeigen ihre eine Leistung aus dem Kopf.
const linesOf = d => d.lines && d.lines.length ? d.lines : [{ pos: 1, service: d.service, unit: d.unit, qty: d.qty, price: d.price, amount: d.amount, vat_rate: d.vat_rate }];
function renderDocument(co, d, cu, docLines) {
  const lines = docLines && docLines.length ? docLines : linesOf(d);
  const groups = taxes(lines), span = groups.length > 1 ? 5 : 4;
  const title = `${d.type} ${d.no}`;
  const addrCo = [co.street, [co.zip, co.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const isInvoice = d.type === 'Rechnung', isStorno = d.type === 'Storno';
  const missing = isInvoice ? invoiceGaps(co, cu) : [];
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – ${esc(co.name)}</title><link rel="stylesheet" href="/print.css"></head><body>
<div class="bar noprint"><a href="/#belege">← Zurück</a><button type="button" id="printBtn">Drucken oder als PDF sichern</button></div>
${missing.length ? `<div class="warn noprint"><b>Für eine gültige Rechnung fehlt noch:</b> ${esc(missing.join(', '))}. Bitte unter Einstellungen bzw. beim Kunden ergänzen.</div>` : ''}
${co.is_demo ? '<div class="warn noprint">Beispielfirma mit erfundenen Daten.</div>' : ''}
<main class="sheet">
  <header><div class="from"><b>${esc(co.name)}</b><span>${esc(addrCo)}</span><span>${esc([co.phone, co.email].filter(Boolean).join(' · '))}</span></div></header>
  <section class="addr"><small>${esc(co.name)} · ${esc(addrCo)}</small><div>${esc(cu.name)}${cu.contact && cu.contact !== cu.name ? `<br>${esc(cu.contact)}` : ''}${cu.street ? `<br>${esc(cu.street)}` : ''}${cu.zip || cu.city ? `<br>${esc([cu.zip, cu.city].filter(Boolean).join(' '))}` : ''}</div></section>
  <section class="meta"><h1>${words(title)}</h1><table>
    <tr><td>Datum</td><td>${fmtD(d.date)}</td></tr>
    <tr><td>Kundennummer</td><td>${esc(cu.no)}</td></tr>
    ${d.customer_ref ? `<tr><td>Ihre Bestellnummer</td><td>${esc(d.customer_ref)}</td></tr>` : ''}
    ${(isInvoice && !d.period) || (isStorno && d.delivered_at) ? `<tr><td>Leistungsdatum</td><td>${fmtD(d.delivered_at || d.date)}</td></tr>` : ''}${d.period ? `<tr><td>Leistungszeitraum</td><td>${esc(d.period)}</td></tr>` : ''}${isInvoice ? `<tr><td>Fällig bis</td><td>${fmtD(d.due)}</td></tr>` : ''}
    ${d.from_no ? `<tr><td>${isStorno ? 'Storno zu Rechnung' : 'Bezug'}</td><td>${esc(d.from_no)}</td></tr>` : ''}
  </table></section>
  <div class="tw"><table class="items"><thead><tr><th>Pos.</th><th>Leistung</th><th class="r">Menge</th><th class="r">Einzelpreis</th>${groups.length > 1 ? '<th class="r">USt.</th>' : ''}<th class="r">Betrag</th></tr></thead>
  <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.service)}</td><td class="r">${num(l.qty)} ${esc(unitTxt(l.unit, l.qty))}</td><td class="r">${eur(l.price)}</td>${groups.length > 1 ? `<td class="r">${num(l.vat_rate ?? d.vat_rate)} %</td>` : ''}<td class="r">${eur(l.amount)}</td></tr>`).join('')}</tbody>
  <tfoot>
    <tr><td colspan="${span}" class="r">Nettobetrag</td><td class="r">${eur(d.amount)}</td></tr>
    ${groups.filter(g => g.rate > 0).map(g => `<tr><td colspan="${span}" class="r">Umsatzsteuer ${num(g.rate)} %${groups.length > 1 ? ` auf ${eur(g.net)}` : ''}</td><td class="r">${eur(g.vat)}</td></tr>`).join('')}
    <tr class="sum"><td colspan="${span}" class="r">Gesamtbetrag</td><td class="r">${eur(d.gross)}</td></tr>
  </tfoot></table></div>
  ${co.small_business ? '<p>Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.</p>' : ''}
  ${isInvoice ? `<p>Bitte überweisen Sie den Gesamtbetrag bis zum ${fmtD(d.due)}${co.iban ? ` auf das unten genannte Konto` : ''}. Verwendungszweck: ${esc(d.no)}.</p>` : ''}
  ${d.type === 'Angebot' ? '<p>Dieses Angebot ist 30 Tage gültig. Wir freuen uns auf Ihren Auftrag.</p>' : ''}
  ${d.type === 'Auftrag' ? '<p>Vielen Dank für Ihren Auftrag. Hiermit bestätigen wir die oben genannte Leistung.</p>' : ''}
  ${isStorno ? `<p>Hiermit stornieren wir die Rechnung ${esc(d.from_no)} vollständig.</p>` : ''}
  ${d.status === 'storniert' ? `<p class="storno">${isInvoice ? 'Diese Rechnung' : 'Dieser Auftrag'} wurde storniert.</p>` : ''}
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
</main><script src="/form.js"></script><script src="/chat.js" data-key="${esc(co.public_key)}"></script></body></html>`;
}

function renderChat(co, cfg) {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chat mit ${esc(co.name)}</title><link rel="stylesheet" href="/chat-window.css"></head><body>
<main id="chat" data-key="${esc(co.public_key)}" data-greeting="${esc(cfg.greeting)}" data-chips="${esc(JSON.stringify(cfg.chips))}">
  <header><div><b>${esc(co.name)}</b><span>Digitaler Assistent${cfg.demo ? ' · Beispielfirma' : ''}</span></div>
    <button type="button" id="close" hidden aria-label="Chat schließen">×</button></header>
  <div id="log" role="log" aria-live="polite"></div>
  <form id="ask"><input id="q" maxlength="500" autocomplete="off" placeholder="Ihre Frage" aria-label="Ihre Frage"><button type="submit">Senden</button></form>
  <p class="legal">${cfg.ai ? 'Hier antwortet eine KI, kein Mensch. Ihre Fragen werden dafür an den KI-Dienst Anthropic übertragen.' : 'Hier antwortet ein Programm, kein Mensch.'} Bitte keine vertraulichen Angaben. Unbeantwortete Fragen speichern wir 30 Tage ohne Namen.${cfg.privacyUrl ? ` <a href="${esc(cfg.privacyUrl)}" target="_blank" rel="noopener">Datenschutz</a>` : ''}</p>
</main>
<template id="contact"><form class="contact" novalidate>
  <b>Kontaktdaten hinterlassen</b>
  <label>Name<input name="name" autocomplete="name" maxlength="200"></label>
  <label>Firma (falls vorhanden)<input name="company" autocomplete="organization" maxlength="200"></label>
  <label>E-Mail<input name="email" type="email" autocomplete="email" maxlength="200"></label>
  <label>Telefon<input name="phone" type="tel" autocomplete="tel" maxlength="60"></label>
  <label>Nachricht<textarea name="message" rows="2" maxlength="1000"></textarea></label>
  <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
  <label class="check"><input type="checkbox" name="consent"><span>Ich bin einverstanden, dass ${esc(co.name)} meine Angaben und meine Fragen aus diesem Chat zur Bearbeitung meiner Anfrage speichert und mich kontaktiert. Ich kann das jederzeit widerrufen.</span></label>
  <p class="err" role="alert"></p><button type="submit">Anfrage senden</button>
</form></template>
<script src="/chat-window.js"></script></body></html>`;
}

// ---------- Lager-Belege ----------
const fmtDT = d => d ? new Date(d).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) + ' Uhr' : '–';
const qtyTxt = (a, base) => a.per_unit > 1 ? `${base / a.per_unit} ${unitTxt(a.unit, base / a.per_unit)} · ${base} ${a.base_unit}` : `${base} ${a.base_unit}`;
const one = async (db, sql, args) => (await db.query(sql, args)).rows[0];

function sheet(co, title, body, { addr = '', meta = [], back = '/#lager', note = '' } = {}) {
  const addrCo = [co.street, [co.zip, co.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} – ${esc(co.name)}</title><link rel="stylesheet" href="/print.css"></head><body>
<div class="bar noprint"><a href="${back}">← Zurück</a><button type="button" id="printBtn">Drucken oder als PDF sichern</button></div>
${co.is_demo ? '<div class="warn noprint">Musterfirma mit erfundenen Daten.</div>' : ''}
<main class="sheet">
  <header><div class="from"><b>${esc(co.name)}</b><span>${esc(addrCo)}</span><span>${esc([co.phone, co.email].filter(Boolean).join(' · '))}</span></div></header>
  ${addr ? `<section class="addr"><small>${esc(co.name)} · ${esc(addrCo)}</small><div>${addr}</div></section>` : '<div class="gap"></div>'}
  <section class="meta"><h1>${words(title)}</h1><table>${meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join('')}</table></section>
  ${body}
  ${note}
  <footer><div>${esc(co.name)}<br>${esc(addrCo)}</div><div></div><div></div></footer>
</main><script src="/print.js"></script></body></html>`;
}

const artTxt = l => `${esc(l.sku)} · ${esc(l.name)}`;
const lotTxt = l => `${esc(l.batch || '–')}${l.best_before ? `<br><span class="nw">MHD ${fmtD(l.best_before)}</span>` : ''}`;
const refMeta = d => d.customer_ref ? [['Bestellnummer des Kunden', esc(d.customer_ref)]] : [];
// Entnahmezeilen mit Artikel, Platz und Positionsnummer des Auftrags
const pickLines = async (db, co, pickId) => (await db.query(
  `SELECT pl.*, a.sku, a.name, a.unit, a.per_unit, a.base_unit, l.code AS from_code, COALESCE(dl.pos, 1) AS opos
     FROM pick_lines pl JOIN articles a ON a.id=pl.article_id LEFT JOIN locations l ON l.id=pl.from_loc LEFT JOIN document_lines dl ON dl.id=pl.line_id
    WHERE pl.pick_id=$1 AND pl.company_id=$2 ORDER BY pl.pos`, [pickId, co.id])).rows;

async function renderWarehouseDoc(db, co, kind, id, { back } = {}) {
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
    const [lines, d, t, st] = await Promise.all([pickLines(db, co, p.id), W('SELECT * FROM documents WHERE id=$1', [p.order_id]),
      W('SELECT * FROM locations WHERE id=$1', [p.to_loc]), W('SELECT * FROM staff WHERE id=$1', [p.picker_id])]);
    const cu = await W('SELECT * FROM customers WHERE id=$1', [d.customer_id]);
    return sheet(co, `Entnahmeauftrag ${p.no}`, `<div class="tw"><table class="items"><thead><tr><th>Pos.</th><th>Artikel</th><th>Charge / MHD</th><th>Von</th><th>Nach</th><th class="r">Menge</th></tr></thead>
      <tbody>${lines.map(l => `<tr><td>${l.opos}</td><td>${artTxt(l)}</td><td>${lotTxt(l)}</td><td class="nw"><b>${esc(l.from_code)}</b></td><td>${esc(t.code)}</td><td class="r">${esc(qtyTxt(l, l.qty_base))}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="sum"><td colspan="5">Versandstücke gesamt</td><td class="r">${p.qty_units}</td></tr></tfoot></table></div>
      <p>Bitte genau diese Chargen entnehmen. Die Charge mit dem kürzesten Mindesthaltbarkeitsdatum geht zuerst raus.</p>`,
    { meta: [['Kundenauftrag', esc(d.no)], ...refMeta(d), ['Kunde', esc(cu.name)], ['Angelegt', fmtDT(p.created_at)], ['Status', p.status === 'offen' ? 'offen, Ware reserviert' : `gepackt von ${esc(st ? st.name : '–')}, ${fmtDT(p.picked_at)}`]] });
  }
  const dn = await W('SELECT * FROM delivery_notes WHERE id=$1 AND company_id=$2', [id, co.id]); if (!dn) return null;
  const [p, lines, d, st, hb] = await Promise.all([W('SELECT * FROM picks WHERE id=$1', [dn.pick_id]), pickLines(db, co, dn.pick_id), W('SELECT * FROM documents WHERE id=$1', [dn.order_id]),
    W('SELECT * FROM staff WHERE id=$1', [dn.staff_id]), W('SELECT * FROM staff WHERE id=$1', [dn.handed_by])]);
  const [cu, to] = await Promise.all([W('SELECT * FROM customers WHERE id=$1', [d.customer_id]), W('SELECT * FROM locations WHERE id=$1', [p.to_loc])]);
  const shipLines = dn.ship_to.split('\n').map(esc);
  const sigs = (await db.query('SELECT role, name, png, signed_at FROM signatures WHERE delivery_note_id=$1', [dn.id])).rows;
  const sig = role => { const s = sigs.find(x => x.role === role); return s ? { ...s, img: `<img class="sig" alt="Unterschrift ${esc(s.name)}" src="data:image/png;base64,${s.png.toString('base64')}">` } : null; };
  const got = sig('empfaenger'), drv = sig('fahrer');
  if (kind === 'ls') {
    const addr = `${shipLines[0] || ''}${dn.ship_hint ? `<br>${esc(dn.ship_hint)}` : ''}${shipLines.slice(1).map(l => `<br>${l}`).join('')}`;
    return sheet(co, `Lieferschein ${dn.no}`, `<div class="tw"><table class="items"><thead><tr><th>Pos.</th><th>Artikel</th><th>Charge / MHD</th><th class="r">Menge</th></tr></thead>
      <tbody>${lines.map(l => `<tr><td>${l.opos}</td><td>${artTxt(l)}${l.per_unit > 1 ? `<br><span class="sub">${l.qty_units} ${esc(unitTxt(l.unit, l.qty_units))} zu je ${l.per_unit} ${esc(l.base_unit)}</span>` : ''}</td><td>${lotTxt(l)}</td><td class="r">${esc(qtyTxt(l, l.qty_base))}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="sum"><td colspan="3">Packstücke gesamt</td><td class="r">${dn.packages}</td></tr></tfoot></table></div>
      <p>Bruch oder Fehlmenge bitte hier eintragen (Position, Stückzahl):</p><div class="write"></div>
      ${got ? `<div class="sign"><div>Ware erhalten · ${fmtDT(got.signed_at)}, ${esc(got.name)}</div><div>${got.img}Unterschrift Empfänger</div></div>` : '<div class="sign"><div>Ware erhalten · Datum, Name</div><div>Unterschrift Empfänger</div></div>'}`,
    { addr, back, meta: [['Belegdatum', fmtD(dn.created_at)], ['Kundennummer', esc(cu.no)], ['Kundenauftrag', esc(d.no)], ...refMeta(d), ['Packstücke', `${dn.packages}`], ['Erstellt von', esc(st ? st.name : '–')]] });
  }
  // wa: Abholnachweis (intern)
  if (!dn.handed_at) return sheet(co, `Abholnachweis zu ${dn.no}`, '<p>Die Ware ist noch nicht an einen Fahrer übergeben.</p>', {});
  const stock = (await db.query(`SELECT a.id, a.sku, a.unit, a.per_unit, a.base_unit, l.code, l.name,
        COALESCE(SUM(CASE WHEN m.to_loc=l.id THEN m.qty_base WHEN m.from_loc=l.id THEN -m.qty_base END),0)::int AS q
      FROM articles a CROSS JOIN locations l LEFT JOIN stock_moves m ON (m.to_loc=l.id OR m.from_loc=l.id) AND m.article_id=a.id
     WHERE l.company_id=$1 AND a.company_id=$1 AND a.id = ANY($2::uuid[]) GROUP BY a.id, l.id ORDER BY a.sku, l.kind, l.code`, [co.id, lines.map(l => l.article_id)])).rows;
  const arts = [...new Set(stock.map(r => r.id))].map(aid => stock.filter(r => r.id === aid));
  const bad = l => l.damaged_units + l.missing_units;
  const state = !dn.delivered_at ? 'dem Fahrer übergeben, unterwegs'
    : `zugestellt ${fmtDT(dn.delivered_at)}, angenommen von ${esc(dn.received_by)}${dn.deviation === 'offen' ? ' · <b>Abweichung noch offen</b>' : dn.deviation === 'geklaert' ? ' · Abweichung geklärt' : ''}`;
  return sheet(co, `Abholnachweis Tour ${dn.tour}`, `<div class="tw"><table class="items"><tbody>
      <tr><td>Kundenauftrag</td><td>${esc(d.no)} · ${esc(cu.name)}</td></tr><tr><td>Lieferschein</td><td>${esc(dn.no)}</td></tr>
      <tr><td>Ziel</td><td>${shipLines.slice(1).join(', ')}${dn.ship_hint ? ' · ' + esc(dn.ship_hint) : ''}</td></tr>
      <tr><td>Übergeben</td><td>${dn.packages} Versandstücke von ${esc(to.code)}</td></tr>
      <tr><td>Übergeben von</td><td>${esc(hb ? `${hb.name}${hb.role ? ' · ' + hb.role : ''}` : '–')}</td></tr>
      <tr><td>Abgeholt von</td><td>${esc(dn.driver)}${dn.carrier ? ' · ' + esc(dn.carrier) : ''}</td></tr>
      <tr><td>Abholzeit</td><td>${fmtDT(dn.handed_at)}</td></tr>
      <tr><td>Status</td><td>${state}</td></tr>
      ${dn.deviation_note ? `<tr><td>Bemerkung</td><td>${esc(dn.deviation_note).replace(/\n/g, '<br>')}</td></tr>` : ''}</tbody></table></div>
      ${drv || got ? `<div class="sign">${drv ? `<div>${drv.img}Unterschrift Fahrer · ${esc(drv.name)}, ${fmtDT(drv.signed_at)}</div>` : ''}${got ? `<div>${got.img}Unterschrift Empfänger · ${esc(got.name)}, ${fmtDT(got.signed_at)}</div>` : ''}</div>` : ''}
      <h3>Übergebene Ware</h3>
      <div class="tw"><table class="items"><thead><tr><th>Pos.</th><th>Artikel</th><th>Charge / MHD</th><th class="r">Menge</th>${dn.delivered_at ? '<th class="r">Bruch</th><th class="r">Fehlt</th><th class="r">Angenommen</th>' : ''}</tr></thead>
      <tbody>${lines.map(l => `<tr><td>${l.opos}</td><td>${artTxt(l)}</td><td>${lotTxt(l)}</td><td class="r">${esc(qtyTxt(l, l.qty_base))}</td>${dn.delivered_at ? `<td class="r">${l.damaged_units}</td><td class="r">${l.missing_units}</td><td class="r"><b>${l.qty_units - bad(l)}</b></td>` : ''}</tr>`).join('')}</tbody></table></div>
      <h3>Aktueller Bestand dieser Artikel</h3>
      <div class="tw"><table class="items"><tbody>${arts.map(rows => rows.filter(r => r.q && rows.filter(x => x.q).length > 1).map(r => `<tr><td>${esc(r.sku)}</td><td>${esc(r.code)} · ${esc(r.name)}</td><td class="r">${esc(qtyTxt(r, r.q))}</td></tr>`).join('')
        + `<tr class="sub-sum"><td>${esc(rows[0].sku)}</td><td>Gesamt im Haus${rows.filter(r => r.q).length === 1 ? `, alles auf ${esc(rows.find(r => r.q).code)}` : ''}</td><td class="r">${esc(qtyTxt(rows[0], rows.reduce((x, r) => x + r.q, 0)))}</td></tr>`).join('')}</tbody></table></div>
      ${dn.delivered_at ? '' : '<p class="sub">„Zugestellt“ gilt erst mit Empfangsbestätigung (Empfänger und Zeit).</p>'}`,
    { meta: [['Interner Beleg', 'nicht für den Kunden'], ['Tour', esc(dn.tour)], ...refMeta(d)] });
}

// Zahlungserinnerung oder Mahnung als Brief
function dunningPage(co, d, cu, x) {
  const t = M.text(co, d, cu, x);
  const addr = [cu.name, cu.contact !== cu.name && cu.contact, cu.street, [cu.zip, cu.city].filter(Boolean).join(' ')].filter(Boolean).map(esc).join('<br>');
  return sheet(co, t.title, `<p>${esc(t.greeting)}</p><p>${esc(t.intro)}</p>
    <table class="items"><tbody>${t.rows.map(([k, v], i) => `<tr${i && i === t.rows.length - 1 ? ' class="sum"' : ''}><td>${esc(k)}</td><td class="r">${eur(v)}</td></tr>`).join('')}</tbody></table>
    <p>${esc(t.pay)}</p><p>${esc(t.outro)}</p><p>Mit freundlichen Grüßen<br>${esc(co.name)}</p>`,
  { addr, back: '/#belege', meta: [['Datum', fmtD(x.created_at)], ['Kundennummer', esc(cu.no)], ['Rechnung', esc(d.no)]] });
}

// Rückrufliste zu einer Charge: Empfänger, Restbestand, Herkunft
function chargePage(co, t) {
  const n = (unit, x) => `${num(x)} ${esc(unitTxt(unit, x))}`;
  const table = (title, head, rows, empty) => `<h3>${title}</h3><div class="tw"><table class="items"><thead><tr>${head.map(h => `<th${h[0] === '>' ? ' class="r"' : ''}>${h.replace('>', '')}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('') || `<tr><td colspan="${head.length}">${empty}</td></tr>`}</tbody></table></div>`;
  const best = [...new Set(t.received.map(r => (r.best_before ? fmtD(r.best_before) : '')).filter(Boolean))].join(', ');
  return sheet(co, `Rückrufliste Charge ${t.batch}`, `${t.warning ? `<p class="storno">${esc(t.warning)}</p>` : ''}
    ${table('Diese Kunden haben die Charge bekommen', ['Kunde', 'Auftrag', 'Lieferschein', '>Geliefert', '>Angenommen', '>Bruch', '>Fehlt'], t.shipped.map(r => `<tr><td><b>${esc(r.customer)}</b>${r.phone || r.email ? `<br><span class="sub">${esc([r.phone, r.email].filter(Boolean).join(' · '))}</span>` : ''}</td>
      <td>${esc(r.order_no)}${r.customer_ref ? `<br><span class="sub">Best. ${esc(r.customer_ref)}</span>` : ''}</td><td>${esc(r.dn_no)}<br><span class="sub">${r.date ? fmtD(r.date) : ''}</span></td><td class="r">${n(r.unit, r.units)}</td><td class="r">${r.accepted === null ? 'noch offen' : r.accepted}</td><td class="r">${r.damaged}</td><td class="r">${r.missing}</td></tr>`), 'Diese Charge ging noch an keinen Kunden.')}
    ${table('Noch im Haus', ['Platz', 'Artikel', '>Menge'], t.on_hand.map(r => `<tr><td>${esc(r.location)}</td><td>${esc(r.article)}</td><td class="r">${n(r.unit, r.units)}</td></tr>`), 'Nichts mehr im Haus.')}
    ${t.written_off.length ? table('Ausgebucht', ['Beleg', 'Artikel', 'Grund', '>Menge'], t.written_off.map(r => `<tr><td>${esc(r.no)}<br><span class="sub">${fmtD(r.date)}</span></td><td>${esc(r.article)}</td><td>${esc(r.reason)}</td><td class="r">${n(r.unit, r.units)}</td></tr>`), '') : ''}
    ${table('Eingegangen von', ['Lieferant', 'Eingang', 'Artikel', '>Menge'], t.received.map(r => `<tr><td>${esc(r.supplier)}${r.supplier_doc ? `<br><span class="sub">Beleg ${esc(r.supplier_doc)}</span>` : ''}</td><td>${esc(r.no)}<br><span class="sub">${fmtD(r.date)}</span></td><td>${esc(r.article)}</td><td class="r">${n(r.unit, r.qty)}</td></tr>`), 'Kein Wareneingang zu dieser Charge.')}`,
  { meta: [['Stand', fmtDT(new Date())], ['MHD', best || '–'], ['Belieferte Kunden', String(new Set(t.shipped.map(r => r.customer_no || r.customer)).size)]] });
}

// Startseite der Demo
function demoPage(ok, state) {
  const note = { angemeldet: 'Sie sind in diesem Browser bereits bei Company OS angemeldet. Beim Start der Demo werden Sie dort abgemeldet.', laeuft: '', neu: '' }[state];
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Company OS · Demo</title><link rel="stylesheet" href="/app.css"></head><body><div class="auth"><main class="box start">
<div class="brand"><div class="logo">C</div><div><b>Company OS</b><small>Demo mit erfundenen Daten</small></div></div>
${ok ? `<h1>Wo bleibt unsere Ware?</h1>
<p class="lead">Begleiten Sie eine Bestellung über 40 Kartons: vom Einlesen über Lager und Fahrer bis zum Rückruf. Sie bedienen dabei die echte Software. Es sind 10 kurze Schritte.</p>
<ul><li>Sie brauchen kein Passwort.</li><li>Sie können nichts kaputt machen. Mit „Von vorn“ beginnt alles neu.</li><li>Alle Firmen, Personen und Preise sind erfunden. Bitte tragen Sie nichts Echtes ein.</li><li>Ihre Eingaben werden nach 7 Tagen gelöscht.</li></ul>
${note ? `<p class="note">${note}</p>` : ''}<p class="err" id="err" role="alert" hidden></p>
${state === 'laeuft' ? '<a class="btn primary" href="/#lager">Demo fortsetzen</a><button class="btn wide" type="button" id="go">Neu beginnen</button>' : '<button class="btn primary" type="button" id="go">Demo starten</button>'}
<p class="foot">Zum Wiedererkennen merkt sich Ihr Browser ein technisch notwendiges Cookie.</p><script src="/demo.js"></script>`
    : '<h1>Diese Demo ist beendet</h1><p class="lead">Der Link ist nicht mehr freigeschaltet. Bitte fragen Sie die Person, die Ihnen den Link gegeben hat.</p>'}
</main></div></body></html>`;
}

module.exports = { demoPage, chargePage, dunningPage, renderWarehouseDoc, renderDocument, renderPublicForm, renderChat, sheet, esc };
