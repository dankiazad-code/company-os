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

module.exports = { renderDocument, renderPublicForm, esc };
