'use strict';
// Reine Rechenregeln für Schichten und Urlaub, ohne Datenbank. Tage sind Texte im Format JJJJ-MM-TT.
const DAY = 864e5;
const ms = d => Date.parse(d + 'T00:00:00Z');
const addDays = (d, n) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
const isDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(ms(d)) && new Date(ms(d)).toISOString().slice(0, 10) === d;
const weekday = d => new Date(ms(d)).getUTCDay() || 7; // 1 = Montag … 7 = Sonntag
const monday = d => addDays(d, 1 - weekday(d));
const today = (t = new Date()) => t.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

// Ostersonntag (Gauß/Butcher)
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
}
// Nur die neun bundesweiten Feiertage. Feiertage einzelner Bundesländer kennt das System nicht.
function holidays(y) {
  const e = easter(y);
  return { [`${y}-01-01`]: 'Neujahr', [addDays(e, -2)]: 'Karfreitag', [addDays(e, 1)]: 'Ostermontag', [`${y}-05-01`]: 'Tag der Arbeit',
    [addDays(e, 39)]: 'Christi Himmelfahrt', [addDays(e, 50)]: 'Pfingstmontag', [`${y}-10-03`]: 'Tag der Deutschen Einheit',
    [`${y}-12-25`]: '1. Weihnachtstag', [`${y}-12-26`]: '2. Weihnachtstag' };
}
const holiday = d => holidays(+d.slice(0, 4))[d] || null;

// Urlaubstage: Arbeitstage der Person ohne bundesweite Feiertage; year begrenzt auf ein Kalenderjahr
function vacationDays(from, to, workDays = [1, 2, 3, 4, 5], year = null) {
  if (year) { if (from < `${year}-01-01`) from = `${year}-01-01`; if (to > `${year}-12-31`) to = `${year}-12-31`; }
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (workDays.includes(weekday(d)) && !holiday(d)) n++;
  return n;
}

const mins = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
// Beginn und Ende einer Schicht in Minuten; Ende vor Beginn heißt: endet am Folgetag
function span(s) {
  const a = ms(s.day) / 6e4 + mins(s.start), b = ms(s.day) / 6e4 + mins(s.end);
  return [a, b <= a ? b + 1440 : b];
}
const overlaps = (a, b) => { const [x, y] = span(a), [u, v] = span(b); return x < v && u < y; };

// Hinweise nach Arbeitszeitgesetz (§§ 3, 4, 5). Sie warnen nur, denn Tarifverträge erlauben Ausnahmen.
function warnings(shifts) {
  const out = {}, add = (id, t) => (out[id] = out[id] || []).push(t);
  const by = new Map();
  for (const s of shifts) {
    const [a, b] = span(s), work = b - a - s.break_min;
    if (work > 600) add(s.id, 'Mehr als 10 Stunden Arbeitszeit');
    if (work > 540 && s.break_min < 45) add(s.id, 'Über 9 Stunden: mindestens 45 Minuten Pause');
    else if (work > 360 && s.break_min < 30) add(s.id, 'Über 6 Stunden: mindestens 30 Minuten Pause');
    if (s.user_id) by.set(s.user_id, [...(by.get(s.user_id) || []), s]);
  }
  for (const list of by.values()) {
    list.sort((x, y) => span(x)[0] - span(y)[0]);
    for (let i = 1; i < list.length; i++) {
      // Geteilte Schichten am selben Tag sind keine Ruhezeit
      if (list[i].day !== list[i - 1].day && span(list[i])[0] - span(list[i - 1])[1] < 660) add(list[i].id, 'Weniger als 11 Stunden Ruhezeit davor');
    }
  }
  return out;
}

module.exports = { addDays, isDay, weekday, monday, today, holiday, vacationDays, span, overlaps, warnings, easter };
