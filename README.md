# Company OS

Kunden, Angebote, Aufträge, Rechnungen und Automatisierungen für kleine Firmen. Jede Firma hat eigene Zugänge und sieht nur ihre eigenen Daten.

## Was es kann

- **Anmeldung** mit eigener E-Mail und eigenem Passwort. Beim ersten Login muss das Startpasswort ersetzt werden. Zwei-Faktor-Anmeldung mit Authenticator-App ist möglich. Nach 5 falschen Versuchen ist der Zugang 15 Minuten gesperrt.
- **Rollen:**
  - Der Administrator legt Firmen und Inhaber-Zugänge an.
  - Der Inhaber verwaltet Team, Firmendaten, Preise und Automatisierungen.
  - Mitarbeiter arbeiten mit Kunden und Belegen.
- **Kunden und Anfragen**: fortlaufende Kundennummern, Einwilligung mit Datum, Suche und Phasen.
- **Angebote, Aufträge, Rechnungen**: fortlaufende Nummern ohne Lücken (AN-, AB-, RE-), Umsatzsteuer oder Kleinunternehmerregel. Druckansicht ergibt A4 bzw. PDF. Rechnungen sind nicht löschbar, nur stornierbar (GoBD); ein Storno ist ein eigener Beleg (ST-) mit negativen Beträgen, danach lässt sich der Auftrag neu berechnen. Der Inhaber kann Aufträge stornieren, solange nichts gepackt oder berechnet ist.
- **Automatisierungen** (einzeln schaltbar):
  - Anfrage führt zum Angebotsentwurf.
  - Ein angenommenes Angebot wird zum Auftrag.
  - Ein erledigter Auftrag wird zur Rechnung.
  - Eine bezahlte Rechnung löst die Dankes-E-Mail mit Bewertungslink aus.
  - Nach 3 Tagen wird automatisch nachgefasst.
  - Nach 14 Tagen geht eine Zahlungserinnerung raus. Ab 28 Tagen wartet die 2. Mahnung auf Freigabe.
  - Die Fristen prüft der Server alle 10 Minuten.
- **Lager und Versand**:
  - Artikel mit Verpackungseinheit (z. B. Karton zu 12 Gläsern), Charge und Mindesthaltbarkeit, Lagerplätze, Lager-Team.
  - Einkaufsbestellung, Wareneingang mit Einlagerung, Bestand je Platz mit „reserviert“ und „frei“.
  - Je Kundenauftrag: Ware zuteilen, Entnahme bestätigen, Lieferschein, Übergabe an den Fahrer (Abholnachweis), Zustellung bestätigen.
  - Die Auftragsverfolgung zeigt auf jeder Station, wer gehandelt hat, welche Menge wo liegt und welcher Beleg dazugehört.
  - Aufträge mit mehreren Artikeln, auch ohne Angebot, mit Bestellnummer des Kunden. Je Artikel ein eigener Steuersatz (z. B. 7 %).
  - Zuteilung nach echtem Chargenbestand: kürzestes MHD zuerst, bei Bedarf über mehrere Chargen und Plätze, abgelaufene Ware nie.
  - Bei der Zustellung werden Bruch und Fehlmenge je Position erfasst. Das Büro klärt die Abweichung, erst danach entsteht die Rechnung, und zwar nur über die angenommene Menge.
  - Rückruf: Herkunft, Empfänger und Restbestand einer Charge, als Druckseite und CSV.
  - Doppelt gesendete Buchungen, Nachdruck und doppelte Übergabe verändern den Bestand nicht (Tests `test/lager.test.js` und `test/positionen.test.js`).
- **Handy-App für Mitarbeiter** unter `/app/`, für Büro und Lager, mit denselben Zugangsdaten. Ohne App-Store: im Browser öffnen und zum Startbildschirm hinzufügen.
  - Scannen mit der Kamera: Artikel (EAN, GS1 mit Charge und MHD, eigene QR-Etiketten unter `/etiketten`), Lagerplätze und Belege. Beim Packen warnt die App vor falschem Artikel und falscher Charge.
  - Wareneingang, Packen, Lieferschein, Übergabe und Zustellung mit Unterschrift, Schadensfotos, Kunden, Notizen, Aufträge.
  - Zeiterfassung mit Pausen, Korrekturen mit Grund (im Änderungsprotokoll), Hinweisen nach dem Arbeitszeitgesetz und Tabelle für den Inhaber.
  - Ohne Internet: Buchungen warten auf dem Handy und werden später in derselben Reihenfolge gesendet, ohne Doppelbuchung. Neu zuteilen, Kunden suchen und Übersichten brauchen Internet. Beim Abmelden werden die Daten auf dem Handy gelöscht.
  - Push-Nachrichten bei neuen Aufträgen, Schäden und Abweichungen (Android; iPhone ab iOS 16.4, wenn die App auf dem Home-Bildschirm liegt). Die Nachrichten laufen verschlüsselt über Google, Apple oder Mozilla.
  - Sprachbefehle sind ausgeschaltet, bis jemand sie einschaltet. Die Spracherkennung kommt vom Browser und schickt die Aufnahme an dessen Anbieter.
  - Zählen per Foto: Das Handy liest alle Barcodes auf einem Foto und zählt sie, auch ohne Internet. Ware ohne Barcode kann eine KI erkennen. Das ist aus, bis ein KI-Schlüssel da ist, die Firma für KI freigegeben ist (Beispielfirmen sind es immer) und der Inhaber es unter „Mehr“ einschaltet. Fotos gehen dann an Anthropic in den USA und werden in Company OS nicht gespeichert. Beides ist ein Vorschlag, den ein Mensch bestätigt: Verdeckte Kartons sieht kein Foto.
  - Lager-Navigation: Der Inhaber zeichnet unter „Mehr“, „Lagerplan“ Regale, Hindernisse und Eingang auf ein Raster. Beim Packen sortiert die App die Plätze nach dem kürzesten Weg (bis 10 Halte garantiert, darüber eine gute Näherung) und zeigt ihn als Karte. Eine Ortung gibt es nicht: Die App rechnet ab dem letzten gepackten Platz.
  - Team-Chat für alle in der Firma, Nachrichten werden nach 90 Tagen gelöscht. Push nennt weder Absender noch Inhalt.
  - Stempelstellen: NFC-Chip oder QR-Aushang am Eingang öffnet direkt „Kommen“ und „Gehen“. Beschreiben kann den Chip nur Chrome auf Android, lesen können ihn auch iPhones ab XS (dort öffnet sich Safari, nicht die App vom Home-Bildschirm). Der Chip beweist keine Anwesenheit, weil sich die Adresse auch von woanders öffnen lässt.
  - Kamera und Push brauchen HTTPS (auf dem Server durch Caddy vorhanden).
- **Austausch mit dem Warenwirtschaftsprogramm**:
  - Aufträge einlesen (`POST /api/orders/import`): CSV in UTF-8 mit `bestellnummer; kunde; artikel; menge; preis` (Preis optional), höchstens 2.000 Zeilen, mit Probelauf. `kunde` ist die Kundennummer oder der genaue Name, `artikel` die Artikelnummer. Dieselbe Bestellnummer eines Kunden wird nie doppelt angelegt.
  - Geprüfte Liefermengen ausgeben (`GET /api/lager/delivery-notes.csv`): nur zugestellte Lieferungen ohne offene Abweichung.
- **Musterlauf für Vorführungen** (Administration → „Musterlauf Oliven anlegen“): legt die Musterfirma „Musterhandel West · Demo“, den Kundenauftrag über 4 Kartons und einen Gast-Zugang (Rolle Mitarbeiter) in einem Schritt an. Auf Wunsch kommt ein zweiter Auftrag mit drei Artikeln dazu, bei dem zwei Chargen verteilt werden. Erneutes Anlegen ersetzt die alte Musterfirma.
- **Postausgang**: Jede E-Mail an Kunden wird gespeichert. Mit eingerichtetem Mailserver gehen sie automatisch raus. Ohne Mailserver bleiben sie sichtbar und lassen sich im Mailprogramm öffnen.
- **Website-Formular**:
  - Öffentlicher Link `/f/<schlüssel>` und Einbettungscode für die eigene Website.
  - Anfragen landen direkt als Kunde im System.
  - Spamschutz: Begrenzung pro Absender und ein unsichtbares Fangfeld.
- **Datenschutz**:
  - Auskunft nach Art. 15 als Datei.
  - Löschung nach Art. 17: vollständig, oder nur Kontaktdaten, wenn Rechnungen aufbewahrt werden müssen.
  - Änderungsprotokoll: wer, wann, was, von welcher IP.
- **Steuerberater-Export**: Rechnungen eines Monats als CSV-Datei (Excel-tauglich).
- **Beispielfirma** auf Knopfdruck, mit 24 erfundenen Kunden über 11 Monate. Gedacht zum Zeigen. E-Mails werden dort nie verschickt.

## Was es (noch) nicht kann

- Keine Teillieferungen: Je Auftrag gibt es eine Entnahme und einen Lieferschein. Abgelehnte Ware wird nicht automatisch zurückgebucht.
- Vor dem Update auf Positionen wurde bei der Entnahme immer die älteste Charge eingetragen. Für diese alten Lieferungen ist die Zuordnung zu Kunden bei einem Rückruf nicht sicher; wo eine Charge dadurch überzogen ist, steht auf der Rückrufliste ein Hinweis.
- Keine E-Rechnung (ZUGFeRD/XRechnung) und kein automatischer Bankabgleich. Zahlungen bucht man mit „Zahlung buchen“.
- Kein Logo-Upload.

## Betrieb auf einem Server (empfohlen: Hetzner, Standort Deutschland)

Voraussetzungen:

- Ein Server mit Ubuntu 24.04. Hetzner CX22 reicht, etwa 4 € im Monat.
- Eine (Sub-)Domain, deren A-Eintrag auf die IP des Servers zeigt, z. B. `os.deinefirma.de`.

```bash
# 1. Docker installieren
curl -fsSL https://get.docker.com | sh

# 2. Company OS auf den Server holen (Repository oder ZIP) und hineinwechseln
cd company-os

# 3. Einstellungen anlegen
cp .env.example .env
nano .env        # DOMAIN, DB_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD ausfüllen

# 4. Starten
docker compose up -d --build
```

Nach etwa einer Minute ist Company OS unter `https://<DOMAIN>` erreichbar. Das HTTPS-Zertifikat holt Caddy automatisch.

**Erste Anmeldung:**

1. Mit `ADMIN_EMAIL` und `ADMIN_PASSWORD` anmelden und ein eigenes Passwort wählen.
2. Unter „Firma mit Inhaber anlegen“ die Firma und den Inhaber eintragen.
3. Das angezeigte Startpasswort dem Inhaber geben.
4. Der Inhaber meldet sich an, wählt sein eigenes Passwort und startet die Einrichtung (Firmendaten, Branche, Preise, Rechnungsangaben).

### Zum Ausprobieren auf dem eigenen PC

Mit Docker Desktop:

```bash
cp .env.example .env     # DB_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD ausfüllen
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

Dann `http://localhost:3000` öffnen. Für echte Kundendaten bitte den Server-Betrieb nutzen.

### E-Mail-Versand einschalten

Die SMTP-Angaben eines Anbieters in die `.env` eintragen, z. B. Brevo, Mailjet oder das Postfach der Firma. Dann `docker compose up -d` ausführen. Absender ist `SMTP_FROM`, Antworten gehen an die E-Mail der Firma.

## Datensicherung

- Der Dienst `backup` sichert die Datenbank jede Nacht um 2 Uhr nach `./backups/` und behält 30 Tage.
- Für eine Kopie außer Haus sollte `./backups/` zusätzlich gesichert werden, z. B. mit restic auf eine Hetzner Storage Box.

**Wiederherstellen:**

```bash
docker compose stop app
docker compose exec -T db pg_restore -U cos -d cos --clean --if-exists < backups/cos-JJJJ-MM-TT-HHMM.dump
docker compose start app
```

## Aktualisieren

```bash
git pull            # oder neue Version entpacken
docker compose up -d --build
```

Datenbank-Änderungen laufen beim Start automatisch (`db/*.sql`, jede Datei genau einmal).

## Verwaltung über die Kommandozeile

```bash
docker compose exec app node src/cli.js create-admin name@firma.de "Name"   # Administrator anlegen
docker compose exec app node src/cli.js reset-password name@firma.de         # Startpasswort neu setzen
```

## Sicherheit

- Passwörter werden mit scrypt gehasht. Sitzungen liegen nur als Hash in der Datenbank. Das Cookie ist `HttpOnly`, `Secure` und `SameSite=Strict`.
- Ändernde Anfragen brauchen einen eigenen Header (Schutz gegen CSRF). Content-Security-Policy, HSTS und X-Frame-Options sind gesetzt.
- Jede Abfrage ist auf die Firma der Sitzung beschränkt. Das prüft der Test `test/flow.test.js`.
- Die Datenbank ist nur im internen Docker-Netz erreichbar.

## Entwicklung

```bash
npm install
DATABASE_URL=postgres://... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm start
TEST_DATABASE_URL=postgres://.../leere_testdb npm test
```

Aufbau:

| Pfad | Inhalt |
| --- | --- |
| `src/server.js` | Routen |
| `src/ops.js` | Fachlogik und Automatisierungen |
| `src/lager.js` | Lager, Chargen, Lieferung, Rückruf |
| `src/import.js`, `src/csv.js` | Aufträge einlesen, CSV |
| `src/auth.js` | Passwörter und TOTP |
| `src/demo.js` | Beispielfirma |
| `src/render.js` | Belege und Formular |
| `public/` | Oberfläche |
| `db/` | Datenbankschema |
