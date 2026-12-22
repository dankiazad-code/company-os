'use strict';
// Entfernungen ohne Kartendienst: Mittelpunkte der Postleitzahlen liegen auf dem eigenen Server.
// Keine Adresse verlässt das System. Kilometer und Fahrzeiten sind deshalb Schätzwerte.
const fs = require('fs');
const path = require('path');

const ROAD = 1.3;   // Straße ist im Schnitt rund 30 % länger als die Luftlinie
const MIN_KM = 2;   // innerhalb derselben Postleitzahl
const rad = x => x * Math.PI / 180;
function airKm(a, b) {
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, s)));
}
// Lieferfahrzeug: die ersten 10 km in der Stadt 30 km/h, bis 50 km Landstraße 60 km/h, darüber Autobahn 75 km/h
const driveMin = km => Math.min(km, 10) * 2 + Math.max(0, Math.min(km, 50) - 10) + Math.max(0, km - 50) * 0.8;
// Fehlt ein Punkt (Kunde von Hand auf eine Tour gesetzt), wird mit 20 km gerechnet
function leg(a, b) {
  const km = a && b ? Math.max(MIN_KM, airKm(a, b) * ROAD) : 20;
  return { km, min: driveMin(km) };
}

const norm = s => String(s || '').toLowerCase().replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
let data = null;
function load() {
  if (data) return data;
  const zips = new Map(), places = new Map();
  for (const line of fs.readFileSync(path.join(__dirname, 'plz-de.txt'), 'utf8').split('\n')) {
    if (!line || line[0] === '#') continue;
    const [zip, lat, lng, names] = line.split(';'), p = { lat: +lat, lng: +lng };
    zips.set(zip, p);
    for (const n of names.split('|')) { const k = norm(n); if (k) (places.get(k) || places.set(k, []).get(k)).push(p); }
  }
  return (data = { zips, places });
}

// Anschrift → Punkt. by: 'plz' oder 'ort' (gröber). Mehrdeutige Orte wie „Neustadt“ werden nicht geraten.
function locate({ zip, city } = {}) {
  const { zips, places } = load(), z = String(zip || '').replace(/^\s*D\s*-?\s*/i, '').trim();
  if (/^\d{5}$/.test(z)) return zips.has(z) ? { ...zips.get(z), by: 'plz' } : { problem: `Die Postleitzahl ${z} ist nicht bekannt` };
  if (z) return { problem: `Die Postleitzahl „${z.slice(0, 12)}“ ist keine deutsche Postleitzahl` };
  if (!norm(city)) return { problem: 'Postleitzahl fehlt' };
  const list = places.get(norm(city));
  if (!list) return { problem: 'Postleitzahl fehlt' };
  const mid = { lat: list.reduce((n, p) => n + p.lat, 0) / list.length, lng: list.reduce((n, p) => n + p.lng, 0) / list.length };
  if (list.some(p => airKm(p, mid) > 25)) return { problem: 'Postleitzahl fehlt, den Ort gibt es mehrmals' };
  return { ...mid, by: 'ort' };
}

module.exports = { locate, leg, driveMin, airKm };
