'use strict';
// Feste Kataloge: Branchen-Vorlagen, Automatisierungen, Quellen.

const PRESETS = {
  handwerk: { label: 'Handwerk & Montage', desc: 'Sanitär, Heizung, Elektro, Ausbau', hero: 'Ihr Meisterbetrieb für Bad, Heizung und Sanierung',
    services: [['Badsanierung komplett', 14800, 'Pauschal'], ['Heizungswartung', 189, 'Termin'], ['Notdienst-Einsatz', 240, 'Einsatz'], ['Wärmepumpe inkl. Montage', 21500, 'Pauschal']] },
  gebaeude: { label: 'Gebäudeservice', desc: 'Reinigung, Hausmeister, Grünpflege', hero: 'Saubere Gebäude, verlässlich jede Woche',
    services: [['Unterhaltsreinigung Büro', 1450, 'Monat'], ['Glasreinigung', 380, 'Einsatz'], ['Hausmeisterservice', 890, 'Monat'], ['Grünpflege Saison', 2400, 'Saison']] },
  handel: { label: 'Handel & Großhandel', desc: 'B2B-Lieferung, Onlineshop, Lager', hero: 'Ware für Gastronomie und Handel, morgen geliefert',
    services: [['Monatsbelieferung Standard', 3200, 'Monat'], ['Erstausstattung Filiale', 18500, 'Pauschal'], ['Expresslieferung', 95, 'Lieferung'], ['Rahmenvertrag Jahr', 42000, 'Jahr']] },
  logistik: { label: 'Transport & Logistik', desc: 'Umzüge, Kurier, Lagerung', hero: 'Umzug und Transport aus einer Hand',
    services: [['Privatumzug 3 Zimmer', 2350, 'Pauschal'], ['Firmenumzug', 9800, 'Pauschal'], ['Lagerfläche', 290, 'Monat'], ['Kurierfahrt regional', 120, 'Fahrt']] },
  beratung: { label: 'Beratung & Dienstleistung', desc: 'Agentur, Kanzlei, Coaching', hero: 'Klarer Plan, messbare Ergebnisse',
    services: [['Erstanalyse', 1200, 'Pauschal'], ['Beratungstag', 1480, 'Tag'], ['Retainer', 3500, 'Monat'], ['Workshop Team', 2900, 'Workshop']] },
};

const SOURCES = ['Website', 'Google', 'Empfehlung', 'Terminbuchung', 'WhatsApp', 'Telefon'];

const FLOWS = [
  { id: 1, name: 'Neue Anfrage erfassen', trig: 'Kunde angelegt oder Website-Formular', act: 'Kundennummer vergeben, Einwilligung speichern, Eingangsbestätigung per E-Mail' },
  { id: 2, name: 'Angebotsentwurf vorbereiten', trig: 'Neue Anfrage mit gewählter Leistung', act: 'Entwurf aus der Preisliste, wartet auf deine Freigabe' },
  { id: 3, name: 'Nachfassen', trig: 'Angebot 3 Tage ohne Antwort', act: 'Freundliche Nachfrage per E-Mail an den Kunden' },
  { id: 4, name: 'Auftrag starten', trig: 'Angebot angenommen', act: 'Auftrag anlegen, Auftragsbestätigung per E-Mail' },
  { id: 5, name: 'Rechnung stellen', trig: 'Auftrag erledigt', act: 'Rechnung erzeugen, Zahlungsziel 14 Tage, per E-Mail senden' },
  { id: 6, name: 'Zahlung zuordnen', trig: 'Zahlung gebucht', act: 'Rechnung als bezahlt markieren, Umsatz aktualisieren' },
  { id: 7, name: 'Mahnwesen', trig: 'Rechnung 14 / 28 Tage offen', act: 'Zahlungserinnerung per E-Mail, ab 28 Tagen 2. Mahnung nur mit Freigabe' },
  { id: 8, name: 'Bewertung anfragen', trig: 'Rechnung bezahlt', act: 'Dankes-E-Mail mit Link zur Google-Bewertung' },
  { id: 9, name: 'Steuerberater-Export', trig: 'Klick auf Monatsexport', act: 'Rechnungsliste als CSV für die Kanzlei' },
  { id: 10, name: 'Wochenüberblick', trig: 'Immer aktuell im Cockpit', act: 'Umsatz, offene Posten, neue Anfragen der Woche' },
];

// Erfundene Beispielkunden, nur für die Beispielfirma.
const SAMPLE_CUSTOMERS = [
  { name: 'Yılmaz Immobilien GmbH', contact: 'Serkan Yılmaz', email: 's.yilmaz@beispiel.de', phone: '0221 482 1190', city: 'Köln', source: 'Empfehlung' },
  { name: 'Familie Becker', contact: 'Anna Becker', email: 'anna.becker@beispiel.de', phone: '0214 330 5521', city: 'Leverkusen', source: 'Website' },
  { name: 'Praxis Dr. Hoffmann', contact: 'Dr. Jana Hoffmann', email: 'praxis.hoffmann@beispiel.de', phone: '0221 901 4400', city: 'Köln', source: 'Google' },
  { name: 'Schneider Hausverwaltung', contact: 'Markus Schneider', email: 'm.schneider@beispiel.de', phone: '0228 711 3080', city: 'Bonn', source: 'Empfehlung' },
  { name: 'Café Lindenblatt', contact: 'Lea Krämer', email: 'hallo@lindenblatt.beispiel.de', phone: '0221 245 7781', city: 'Köln', source: 'WhatsApp' },
  { name: 'Özdemir Logistik', contact: 'Emre Özdemir', email: 'e.oezdemir@beispiel.de', phone: '02202 93 118', city: 'Bergisch Gladbach', source: 'Website' },
  { name: 'Wagner & Söhne KG', contact: 'Peter Wagner', email: 'p.wagner@beispiel.de', phone: '0211 553 2040', city: 'Düsseldorf', source: 'Google' },
  { name: 'Hotel am Rhein', contact: 'Daniel Fuchs', email: 'd.fuchs@hotel-rhein.beispiel.de', phone: '0228 400 9100', city: 'Bonn', source: 'Terminbuchung' },
];

module.exports = { PRESETS, SOURCES, FLOWS, SAMPLE_CUSTOMERS };
