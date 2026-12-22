'use strict';
// Barcodes deuten. Dieselbe Datei läuft auf dem Server (src/mobil.js) und ohne Internet in der App.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.CosCodes = factory();
})(typeof self !== 'undefined' ? self : this, function () {
function gtinOk(d) {
  if (!/^(\d{8}|\d{12,14})$/.test(d)) return false;
  const p = d.padStart(14, '0');
  let n = 0;
  for (let i = 0; i < 13; i++) n += +p[i] * (i % 2 ? 1 : 3);
  return (10 - (n % 10)) % 10 === +p[13];
}
// EAN-8, UPC, EAN-13 und GTIN-14 bezeichnen denselben Artikel, wenn nur führende Nullen abweichen
const normCode = s => { const t = String(s ?? '').trim().slice(0, 120).toUpperCase(); return gtinOk(t) ? t.padStart(14, '0') : t; };
function gs1Date(s, monthEnd) {
  const y = 2000 + +s.slice(0, 2), m = +s.slice(2, 4); let d = +s.slice(4, 6);
  if (m < 1 || m > 12) return null;
  if (!d) d = monthEnd ? new Date(Date.UTC(y, m, 0)).getUTCDate() : 1; // Tag 00 = Monatsende
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
}
// GS1-128 / DataMatrix auf Kartons: enthält oft GTIN, Charge und Mindesthaltbarkeitsdatum
const FIXED = { '00': 18, '01': 14, '02': 14, 11: 6, 12: 6, 13: 6, 15: 6, 16: 6, 17: 6, 20: 2 };
const VARIABLE = { 10: 20, 21: 20, 22: 20, 30: 8, 37: 8, 240: 30, 241: 30, 400: 30 };
function parseCode(raw) {
  const text = String(raw ?? '').slice(0, 300).trim();
  const plain = { text: normCode(text.replace(/[\x00-\x1f]/g, '')), gtin: null, batch: '', best_before: null };
  let s = text.replace(/^\](C1|d2|Q3|e0)/, '');
  const marked = s !== text || s.includes('\x1d');
  s = s.replace(/^\x1d/, '');
  const ai = {};
  if (/^\(\d{2,4}\)/.test(s)) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) ai[m[1]] = m[2].trim();
  } else {
    if (!marked && !(/^0[12]\d{14}/.test(s) && s.length > 16 && gtinOk(s.slice(2, 16)))) return plain;
    while (s) {
      const two = s.slice(0, 2), three = s.slice(0, 3);
      if (FIXED[two]) {
        const n = FIXED[two]; if (s.length < 2 + n) return plain;
        ai[two] = s.slice(2, 2 + n); s = s.slice(2 + n).replace(/^\x1d/, '');
      } else if (/^3[1-6]\d\d/.test(s)) { if (s.length < 10) return plain; s = s.slice(10).replace(/^\x1d/, ''); } // Gewichte und Maße
      else {
        const k = VARIABLE[two] ? two : VARIABLE[three] ? three : null;
        if (!k) return plain;
        const end = s.indexOf('\x1d'), v = end < 0 ? s.slice(k.length) : s.slice(k.length, end);
        if (!v || v.length > VARIABLE[k]) return plain;
        ai[k] = v; s = end < 0 ? '' : s.slice(end + 1);
      }
    }
  }
  const g = ai['01'] || ai['02'];
  if (!g || !gtinOk(g)) return plain;
  const bb = ai[15] || ai[17];
  return { text: normCode(g), gtin: normCode(g), batch: ai[10] || '', best_before: bb && /^\d{6}$/.test(bb) ? gs1Date(bb, true) : null };
}

return { gtinOk, normCode, parseCode };
});
