'use strict';
// CSV lesen und schreiben (Trennzeichen beim Schreiben immer Semikolon, Excel-tauglich).
const { UserError } = require('./ops');

// Zellen, die Excel als Formel ausführen würde, bekommen ein Hochkomma vorangestellt.
const cell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[;"\r\n']/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCsv = rows => '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n');

// Liefert [{line, cells}] mit der Zeilennummer in der Datei. Trennzeichen wird aus der Kopfzeile erkannt.
function parseCsv(text) {
  const s = String(text ?? '').replace(/^\ufeff/, '');
  const firstLine = (s.split(/\r?\n/).find(l => l.trim()) || '').replace(/"[^"]*"/g, '');
  const sep = [';', '\t', ','].map(ch => [ch, firstLine.split(ch).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let cells = [], cur = '', quoted = false, line = 1, start = 1;
  const endRow = () => {
    cells.push(cur.trim()); cur = '';
    if (cells.some(x => x !== '')) rows.push({ line: start, cells });
    cells = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === '\n') line++; cur += ch; }
    } else if (ch === '"' && cur.trim() === '') { quoted = true; cur = ''; }
    else if (ch === sep) { cells.push(cur.trim()); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      endRow(); line++; start = line;
    } else cur += ch;
  }
  if (quoted) throw new UserError(`Die Datei ist unvollständig: Ein Anführungszeichen ab Zeile ${start} wird nicht geschlossen.`);
  endRow();
  return rows;
}

// Zahl mit Dezimalkomma oder Dezimalpunkt. „1.000“ ist nicht eindeutig (tausend oder eins) und wird abgelehnt.
function parseNumber(v) {
  const s = String(v ?? '').replace(/\s|€|EUR/gi, '');
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return { error: `„${s}“ ist nicht eindeutig, bitte ohne Tausenderpunkt schreiben` };
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) return { value: Number(s.replace(/\./g, '').replace(',', '.')) };
  if (/^\d+([.,]\d+)?$/.test(s)) return { value: Number(s.replace(',', '.')) };
  return { error: `„${String(v ?? '').slice(0, 40)}“ ist keine gültige Zahl` };
}

module.exports = { toCsv, parseCsv, parseNumber };
