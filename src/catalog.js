'use strict';
// Feste Kataloge: Branchen-Vorlagen, Automatisierungen, Quellen.

const PRESETS = {
  handwerk: { label: 'Handwerk & Montage', desc: 'Sanitär, Heizung, Elektro, Ausbau', hero: 'Ihr Meisterbetrieb für Bad, Heizung und Sanierung',
    services: [['Badsanierung komplett', 14800, 'Pauschal'], ['Heizungswartung', 189, 'Termin'], ['Notdienst-Einsatz', 240, 'Einsatz'], ['Wärmepumpe inkl. Montage', 21500, 'Pauschal']] },
  gebaeude: { label: 'Gebäudeservice', desc: 'Reinigung, Hausmeister, Grünpflege', hero: 'Saubere Gebäude, verlässlich jede Woche',
    services: [['Unterhaltsreinigung Büro', 1450, 'Monat'], ['Glasreinigung', 380, 'Einsatz'], ['Hausmeisterservice', 890, 'Monat'], ['Grünpflege Saison', 2400, 'Saison']] },
  handel: { label: 'Handel & Großhandel', desc: 'B2B-Lieferung, Onlineshop, Lager', hero: 'Ware für Gastronomie und Handel, morgen geliefert',
    services: [['Monatsbelieferung Standard', 3200, 'Monat'], ['Erstausstattung Filiale', 18500, 'Pauschal'], ['Expresslieferung', 95, 'Lieferung'], ['Rahmenvertrag Jahr', 42000, 'Jahr']] },
  lebensmittel: { label: 'Lebensmittel-Import & Großhandel', desc: 'Import aus der Türkei, Belieferung von Supermärkten, Lagerplatz-Vermietung', hero: 'Türkische Spezialitäten für den deutschen Lebensmittelhandel',
    services: [['Erstlistung Sortiment (Starterpaket)', 4800, 'Pauschal'], ['Palette Trockensortiment (Hülsenfrüchte, Bulgur, Reis)', 1150, 'Palette'], ['Palette Konserven & Feinkost (Ajvar, Paprikapaste, Oliven)', 1680, 'Palette'], ['Karton Süßwaren & Snacks (Lokum, Helva)', 54, 'Karton'], ['Kühlware Molkerei (Ayran, Weißkäse)', 2150, 'Palette'], ['Wöchentliche Belieferung Filiale', 2900, 'Lieferung'], ['Regalpflege & Merchandising', 340, 'Monat'], ['Lager: Regalplatz-Miete (Palettenstellplatz)', 18, 'Monat'], ['Lager: Ein- und Auslagerung', 6.5, 'Palette'], ['Lager: Kommissionierung', 42, 'Stunde']],
    customers: [
      ['Frischemarkt Ehrenfeld', 'Jörg Brandt', 'Köln'], ['Supermarkt Lindner Kalk', 'Sabine Lindner', 'Köln'], ['Marktkauf Pulheim', 'Uwe Hansen', 'Pulheim'],
      ['Feinkost Arslan', 'Zeynep Arslan', 'Köln'], ['Nahversorger Brühl-Mitte', 'Thomas Weber', 'Brühl'], ['Frischecenter Leverkusen', 'Monika Krause', 'Leverkusen'],
      ['Großmarkt Rheinland Einkauf', 'Stefan Kühn', 'Düsseldorf'], ['Supermarkt Kaya', 'Deniz Kaya', 'Bonn'], ['Familienmarkt Hürth', 'Andrea Vogel', 'Hürth'],
      ['Bio & Feinkost Weiß', 'Claudia Weiß', 'Düsseldorf'], ['Getränke- und Lebensmittelmarkt Şahin', 'Burak Şahin', 'Dormagen'], ['Markthalle Bergheim', 'Frank Richter', 'Bergheim'],
      ['Einkaufsgenossenschaft Westmärkte', 'Petra Schmitz', 'Köln'], ['Kantinen-Service Rhein', 'Kevin Braun', 'Köln'], ['Supermarkt Demir', 'Ali Demir', 'Frechen'],
      ['Frischemarkt Kerpen', 'Julia Hartmann', 'Kerpen'], ['Gastro-Großhandel Bosporus', 'Murat Aydın', 'Köln'], ['Nahkauf Siegburg', 'Martin Neumann', 'Siegburg'],
      ['Lebensmittelmarkt Özkan', 'Emre Özkan', 'Bonn'], ['Supermarkt Koch Wesseling', 'Stefan Koch', 'Wesseling'], ['Restaurantkette Anatolia', 'Serkan Yılmaz', 'Köln'],
      ['Frischemarkt Porz', 'Lea Krämer', 'Köln'], ['Feinkostladen Hoffmann', 'Jana Hoffmann', 'Bonn'], ['Supermarkt Fuchs Troisdorf', 'Daniel Fuchs', 'Troisdorf'],
    ] },
  logistik: { label: 'Transport & Logistik', desc: 'Umzüge, Kurier, Lagerung', hero: 'Umzug und Transport aus einer Hand',
    services: [['Privatumzug 3 Zimmer', 2350, 'Pauschal'], ['Firmenumzug', 9800, 'Pauschal'], ['Lagerfläche', 290, 'Monat'], ['Kurierfahrt regional', 120, 'Fahrt']] },
  beratung: { label: 'Beratung & Dienstleistung', desc: 'Agentur, Kanzlei, Coaching', hero: 'Klarer Plan, messbare Ergebnisse',
    services: [['Erstanalyse', 1200, 'Pauschal'], ['Beratungstag', 1480, 'Tag'], ['Retainer', 3500, 'Monat'], ['Workshop Team', 2900, 'Workshop']] },
  bau: { label: 'Bau & Renovierung', desc: 'Rohbau, Trockenbau, Maler, Fliesen', hero: 'Bauen und Renovieren, sauber geplant und termintreu',
    services: [['Malerarbeiten Wohnung', 2400, 'Pauschal'], ['Fliesenarbeiten', 65, 'm²'], ['Trockenbau', 48, 'm²'], ['Stundenlohn Facharbeiter', 58, 'Stunde']] },
  kfz: { label: 'Kfz & Werkstatt', desc: 'Reparatur, Inspektion, Reifen, Handel', hero: 'Ihre Werkstatt für Inspektion, Reparatur und Reifen',
    services: [['Inspektion', 289, 'Termin'], ['Reifenwechsel', 49, 'Termin'], ['HU/AU-Vorbereitung', 139, 'Termin'], ['Arbeitsstunde Werkstatt', 98, 'Stunde']] },
  gastro: { label: 'Gastronomie & Catering', desc: 'Restaurant, Café, Catering, Events', hero: 'Catering und Feiern, die Ihre Gäste begeistern',
    services: [['Catering pro Person', 38, 'Person'], ['Buffet Firmenfeier', 1900, 'Pauschal'], ['Raummiete Abend', 650, 'Abend'], ['Servicekraft', 32, 'Stunde']] },
  gesundheit: { label: 'Gesundheit & Pflege', desc: 'Praxis, Pflegedienst, Therapie', hero: 'Persönliche Betreuung, auf die Sie sich verlassen können',
    services: [['Erstgespräch', 90, 'Termin'], ['Behandlung', 75, 'Termin'], ['Hausbesuch', 110, 'Einsatz'], ['Betreuung', 39, 'Stunde']] },
  beauty: { label: 'Friseur & Kosmetik', desc: 'Salon, Kosmetik, Nagelstudio', hero: 'Termin buchen und entspannt wieder rausgehen',
    services: [['Schnitt & Styling', 45, 'Termin'], ['Färben', 85, 'Termin'], ['Kosmetikbehandlung', 69, 'Termin'], ['Gutschein', 50, 'Stück']] },
  immobilien: { label: 'Immobilien & Verwaltung', desc: 'Makler, Hausverwaltung, Vermietung', hero: 'Ihre Immobilie in guten Händen',
    services: [['WEG-Verwaltung je Einheit', 28, 'Monat'], ['Mietverwaltung je Einheit', 32, 'Monat'], ['Wertermittlung', 690, 'Pauschal'], ['Vermietungsservice', 1500, 'Pauschal']] },
  it: { label: 'IT & Software', desc: 'IT-Service, Webdesign, Software', hero: 'IT, die einfach funktioniert',
    services: [['IT-Betreuung Pauschale', 390, 'Monat'], ['Website-Erstellung', 2900, 'Pauschal'], ['Support-Stunde', 95, 'Stunde'], ['Einrichtung Arbeitsplatz', 180, 'Stück']] },
  sonstige: { label: 'Sonstige', desc: 'Eigene Leistungen frei eintragen', hero: 'Ihr Ansprechpartner für Qualität und Service',
    services: [['Leistung pauschal', 500, 'Pauschal'], ['Arbeitsstunde', 60, 'Stunde'], ['Anfahrt', 35, 'Einsatz']] },
};

const SOURCES = ['Website', 'Google', 'Empfehlung', 'Terminbuchung', 'WhatsApp', 'Telefon'];

const FLOWS = [
  { id: 1, name: 'Neue Anfrage erfassen', trig: 'Kunde angelegt oder Website-Formular', act: 'Kundennummer vergeben, Einwilligung speichern, Eingangsbestätigung per E-Mail' },
  { id: 2, name: 'Angebotsentwurf vorbereiten', trig: 'Neue Anfrage mit gewählter Leistung', act: 'Entwurf aus der Preisliste, wartet auf deine Freigabe' },
  { id: 3, name: 'Nachfassen', trig: 'Angebot 3 Tage ohne Antwort', act: 'Freundliche Nachfrage per E-Mail an den Kunden' },
  { id: 4, name: 'Auftrag starten', trig: 'Angebot angenommen', act: 'Auftrag anlegen, Auftragsbestätigung per E-Mail' },
  { id: 5, name: 'Rechnung stellen', trig: 'Ware zugestellt und ohne offene Abweichung, oder Auftrag erledigt', act: 'Rechnung über die angenommene Menge mit eurem Zahlungsziel, per E-Mail senden' },
  { id: 6, name: 'Zahlung zuordnen', trig: 'Zahlung gebucht', act: 'Teilzahlung abziehen oder Rechnung als bezahlt markieren' },
  { id: 7, name: 'Mahnwesen', trig: 'Rechnung über das Zahlungsziel hinaus offen', act: 'Zahlungserinnerung per E-Mail, danach 1. und 2. Mahnung nur mit Freigabe' },
  { id: 8, name: 'Bewertung anfragen', trig: 'Rechnung bezahlt', act: 'Dankes-E-Mail mit Link zur Google-Bewertung' },
  { id: 9, name: 'Steuerberater-Export', trig: 'Klick auf Monatsexport', act: 'Rechnungsliste als CSV für die Kanzlei' },
  { id: 10, name: 'Wochenüberblick', trig: 'Immer aktuell im Cockpit', act: 'Umsatz, offene Posten, neue Anfragen der Woche' },
  { id: 11, name: 'Nachbestellung vorschlagen', trig: 'Verfügbare Ware erreicht den eingestellten Meldebestand', act: 'Bestellvorschlag mit Menge und Lieferant, wartet auf deine Freigabe' },
  { id: 12, name: 'Vor Ablauf warnen', trig: 'Mindesthaltbarkeit einer Charge läuft bald ab', act: 'Warnung im Cockpit: ab 30 Tagen (je Artikel einstellbar), noch einmal bei 7 Tagen und bei abgelaufener Ware' },
  { id: 15, name: 'Regalmiete vorbereiten', trig: 'Neuer Monat beginnt und Regalplätze sind vermietet', act: 'Mietrechnung je Mieter ausrechnen, wartet auf deine Freigabe' },
  { id: 50, name: 'Touren vorschlagen', trig: 'Werktags ab 16 Uhr, wenn Fahrzeuge und offene Lieferungen da sind', act: 'Touren für den nächsten Werktag als Entwurf, wartet auf deine Freigabe' },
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
