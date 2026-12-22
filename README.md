# Company OS

Kunden, Angebote, Aufträge, Rechnungen und Automatisierungen für kleine Firmen. Jede Firma hat eigene Zugänge und sieht nur ihre eigenen Daten.

## Was es kann

- **Anmeldung** mit eigener E-Mail und eigenem Passwort. Beim ersten Login muss das Startpasswort ersetzt werden. Zwei-Faktor-Anmeldung mit Authenticator-App ist möglich. Nach 5 falschen Versuchen ist 15 Minuten Pause.
- **Rollen:**
  - Der Administrator legt Firmen und Inhaber-Zugänge an.
  - Der Inhaber verwaltet Team, Firmendaten, Preise und Automatisierungen.
  - Mitarbeiter arbeiten mit Kunden und Belegen.
- **Kunden und Anfragen**: fortlaufende Kundennummern, Einwilligung mit Datum, Suche und Phasen.
- **Angebote, Aufträge, Rechnungen**: fortlaufende Nummern ohne Lücken (AN-, AB-, RE-), Umsatzsteuer oder Kleinunternehmerregel. Druckansicht ergibt A4 bzw. PDF. Rechnungen sind nicht löschbar, nur stornierbar (GoBD); ein Storno ist ein eigener Beleg (ST-) mit negativen Beträgen, danach lässt sich der Auftrag neu berechnen. Der Inhaber kann Aufträge stornieren, solange nichts gepackt oder berechnet ist.
- **Automatisierungen** (einzeln schaltbar):
  - Anfrage führt zum Angebotsentwurf.
  - Ein angenommenes Angebot wird zum Auftrag.
  - Bestätigt das Lager die Zustellung ohne Abweichung oder ist die Abweichung geklärt, entsteht die Rechnung von selbst. Fehlen Pflichtangaben (Anschrift, Steuernummer), wartet sie im Cockpit. Aufträge ohne Lagerware werden mit „Erledigt“ zur Rechnung.
  - Eine bezahlte Rechnung löst die Dankes-E-Mail mit Bewertungslink aus.
  - Nach 3 Tagen wird automatisch nachgefasst.
  - 3 Tage nach Fälligkeit geht eine Zahlungserinnerung raus. 14 und 28 Tage nach Fälligkeit warten die 1. und 2. Mahnung auf Freigabe. Zahlungsziel, Fristen, Gebühren und Verzugszinsen stehen unter „Firma & Preise“, ein eigenes Zahlungsziel beim Kunden. Gemahnt wird nur der offene Rest; strittige Rechnungen bekommen einen Mahnstopp.
  - Die Fristen prüft der Server alle 10 Minuten.
- **Lager und Versand**:
  - Artikel mit Verpackungseinheit (z. B. Karton zu 12 Gläsern), Charge und Mindesthaltbarkeit, Lagerplätze, Lager-Team.
  - Einkaufsbestellung, Wareneingang mit Einlagerung, Bestand je Platz mit „reserviert“ und „frei“.
  - Automatische Nachbestellung: Je Artikel lassen sich Meldebestand, Bestellmenge und Lieferant hinterlegen. Erreicht die verfügbare Ware (frei minus offene Aufträge plus erwartete Lieferungen) den Meldebestand, erscheint im Cockpit ein Bestellvorschlag. Erst die Freigabe legt die Einkaufsbestellung an. An den Lieferanten verschickt das System nichts, es liefert nur den fertigen Bestelltext. „Nicht nötig“ pausiert den Artikel für 7 Tage.
  - Warnung vor ablaufender Ware: Das Cockpit meldet Chargen 30 Tage vor dem Mindesthaltbarkeitsdatum (je Artikel einstellbar), noch einmal bei 7 Tagen und wenn sie abgelaufen sind. „Gesehen“ gilt bis zur nächsten Stufe. Ausbuchen (entsorgt, gespendet, zurück an den Lieferanten) macht immer ein Mensch; jede Ausbuchung hat eine Nummer (AU-), einen Grund und steht auch in der Rückrufliste.
  - Einkaufsbestellungen lassen sich stornieren, solange kein Eingang gebucht ist.
  - Je Kundenauftrag: Ware zuteilen, Entnahme bestätigen, Lieferschein, Übergabe an den Fahrer (Abholnachweis), Zustellung bestätigen.
  - Die Auftragsverfolgung zeigt auf jeder Station, wer gehandelt hat, welche Menge wo liegt und welcher Beleg dazugehört.
  - Aufträge mit mehreren Artikeln, auch ohne Angebot, mit Bestellnummer des Kunden. Je Artikel ein eigener Steuersatz (z. B. 7 %).
  - Zuteilung nach echtem Chargenbestand: kürzestes MHD zuerst, bei Bedarf über mehrere Chargen und Plätze, abgelaufene Ware nie.
  - Bei der Zustellung werden Bruch und Fehlmenge je Position erfasst. Das Büro klärt die Abweichung, erst danach entsteht die Rechnung, und zwar nur über die angenommene Menge.
  - Rückruf: Herkunft, Empfänger und Restbestand einer Charge, als Druckseite und CSV.
  - Doppelt gesendete Buchungen, Nachdruck und doppelte Übergabe verändern den Bestand nicht (Tests `test/lager.test.js` und `test/positionen.test.js`).
- **Tourenplanung** (Menü „Touren“):
  - Verteilt offene Lieferungen auf die eigenen Fahrzeuge, mit Reihenfolge, Ankunftszeiten, Kilometern und Pausen. Beachtet Platz im Fahrzeug, Annahmezeiten und Ruhetage der Kunden, Wunschtermine, höchstens 9 Stunden Fahrt und Abwesenheiten aus dem Schichtplan (ohne den Grund zu zeigen).
  - Die Automatik schlägt werktags ab 16 Uhr die Touren für den nächsten Werktag vor. Freigeben muss sie immer ein Mensch. Verschieben, Reihenfolge und Fahrer lassen sich von Hand ändern.
  - Nach der Freigabe sieht der Fahrer nur seine eigene Tour in der Handy-App: beladen und zählen, einmal unterschreiben, zustellen oder „Nicht zugestellt“ mit Grund. Das geht auch ohne Internet. Für Fahrer ohne Zugang gibt es ein Tourenblatt mit Ladeliste.
  - Entfernungen kommen aus einer mitgelieferten Postleitzahlen-Tabelle auf dem eigenen Server. Es geht keine Kundenadresse an einen Kartendienst, der Standort der Fahrer wird nicht erfasst. Postleitzahlen: [GeoNames](https://www.geonames.org/), Lizenz [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), je Postleitzahl zusammengefasst.
- **Kundenportal** (Menü „Kundenportal“, nur Inhaber, anfangs ausgeschaltet):
  - Kunden melden sich unter `/portal/<schlüssel>` an und sehen nur ihre eigenen Lieferungen: Verlauf von der Bestellung bis zur Zustellung, Ware mit Charge und MHD, Lieferschein, gemeldete Abweichungen.
  - Preise, Bestand, Lagerplätze, Fahrer und interne Notizen werden nicht übertragen. Der Lieferschein nennt wie auf Papier, wer ihn erstellt hat.
  - Eigene Zugänge, getrennt von den Mitarbeitern. Der Inhaber legt sie an und gibt das Startpasswort weiter; es geht keine E-Mail raus.
  - Eine E-Mail-Adresse gehört je Firma zu genau einem Kunden. Ein voraussichtlicher Liefertermin wird nicht angezeigt, weil Company OS ihn nicht erfasst.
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
- **Schichtplan**:
  - Wochenplan je Person, offene Schichten, Entwurf und Freigabe, Vorwoche kopieren.
  - Hinweise nach Arbeitszeitgesetz: über 10 Stunden, zu kurze Pause, unter 11 Stunden Ruhezeit. Sie warnen nur.
  - Tausch: Schicht abgeben oder gegen eine andere tauschen. Erst sagt die andere Person zu, dann genehmigt der Inhaber.
- **Urlaub und Krankmeldung**:
  - Urlaub beantragen und genehmigen, mit Urlaubskonto. Gezählt werden Arbeitstage ohne bundesweite Feiertage.
  - Krankmeldung nur mit Beginn und voraussichtlichem Ende. Einen Grund lässt auch die Datenbank nicht zu.
  - Krankmeldungen sehen nur die Person selbst und der Inhaber, nicht der Plattform-Administrator und nicht das Team. Im Protokoll steht neutral „Abwesenheit bearbeitet“. Löschung 24 Monate nach dem Ende.
  - Genehmigter Urlaub und gesehene Krankmeldungen öffnen die betroffenen Schichten.
- **Schulungen**: Schritte und eigenes Video (MP4/WebM, höchstens 300 MB), Nachweis je Person, neue Bestätigung nach Änderungen. Drei Textvorlagen zum Anpassen.
- **Musterlauf für Vorführungen** (Administration → „Musterlauf Oliven anlegen“): legt die Musterfirma „Musterhandel West · Demo“, den Kundenauftrag über 4 Kartons und einen Gast-Zugang (Rolle Mitarbeiter) in einem Schritt an. Auf Wunsch kommt ein zweiter Auftrag mit drei Artikeln dazu, bei dem zwei Chargen verteilt werden. Erneutes Anlegen ersetzt die alte Musterfirma.
- **Demo-Link für Interessenten** (Administration → „Demo-Link einschalten“, anfangs ausgeschaltet): Wer den geheimen Link öffnet, klickt ohne Passwort durch eine eigene Musterfirma. Ein Rundgang führt in 10 Schritten von der Bestellung über 40 Kartons bis zum Rückruf. Besucher sehen weder einander noch echte Firmen; Zugänge, Einstellungen und E-Mail-Versand sind gesperrt. Der Link gilt 30 Tage, ein Besuch wird nach 7 Tagen gelöscht. „Ausschalten“ beendet alle Demos sofort und löscht ihre Daten.
- **Postausgang**: Jede E-Mail an Kunden wird gespeichert. Mit eingerichtetem Mailserver gehen sie automatisch raus. Ohne Mailserver bleiben sie sichtbar und lassen sich im Mailprogramm öffnen.
- **Website-Formular**:
  - Öffentlicher Link `/f/<schlüssel>` und Einbettungscode für die eigene Website.
  - Anfragen landen direkt als Kunde im System.
  - Spamschutz: Begrenzung pro Absender und ein unsichtbares Fangfeld.
- **Website-Chatbot** (unter „Website-Chatbot“, nach dem Update ausgeschaltet):
  - Einbau in jede Website mit einer Zeile (`/chat.js`), dazu ein direkter Link `/c/<schlüssel>`.
  - Antwortet nur mit den Antworten, die die Firma dort einträgt, und mit Leistungen und Kontaktdaten aus den Firmendaten. Preise nennt er von sich aus nicht. Weiß er etwas nicht, sagt er das und bietet das Kontaktformular an.
  - Anfragen aus dem Chat landen mit Einwilligung und den gestellten Fragen unter „Kunden & Anfragen“.
  - Gespräche werden nicht gespeichert. Nur unbeantwortete Fragen bleiben 30 Tage stehen; E-Mail-Adressen und Telefonnummern werden dabei entfernt.
  - Freie Antworten mit KI sind zuschaltbar. Voraussetzung sind `ANTHROPIC_API_KEY` in der `.env` und bei echten Firmen die Freigabe durch den Administrator. Der Chatbot verbraucht höchstens die Hälfte des Monatslimits, danach und bei Störungen antwortet er nach festen Regeln.
- **KI-Assistent** (aus, bis ein kostenpflichtiger KI-Zugang eingerichtet ist):
  - Liest eine eingefügte Kundenanfrage, schlägt Positionen aus der Preisliste vor, schreibt einen Antwortentwurf und nennt offene Punkte.
  - Angebot und E-Mail entstehen erst auf Klick. Preise kommen aus der Preisliste, nie vom KI-Dienst.
  - Alle anderen Funktionen arbeiten ohne KI.
- **Datenschutz**:
  - Auskunft nach Art. 15 als Datei.
  - Löschung nach Art. 17: vollständig, oder nur Kontaktdaten, wenn Rechnungen aufbewahrt werden müssen.
  - Änderungsprotokoll: wer, wann, was, von welcher IP.
- **Steuerberater-Export**: Rechnungen eines Monats als CSV-Datei (Excel-tauglich).
- **Gewinn-Auswertung** (Menüpunkt „Gewinn“, nur für den Inhaber):
  - Rangliste der Kunden und Produkte nach Rohgewinn, mit Umsatz und Marge, für Monat, Jahr, 12 Monate oder alles, auch als CSV. Ein Klick auf eine Zeile zeigt, woraus sie sich zusammensetzt.
  - Einkaufspreise trägt der Inhaber dort ein, netto je Verkaufseinheit und mit „gilt ab“. Vor dem ersten Preis gilt der erste Preis. Für Leistungen ohne Ware sind es die direkten Kosten, 0 ist erlaubt.
  - Umsatz sind alle gestellten Rechnungen abzüglich Stornos, auch unbezahlte. Bruch und Fehlmenge zählen als Verlust. Fehlt ein Einkaufspreis, steht dort „Preis fehlt“ statt eines Gewinns.
  - Mitarbeiter, Demo-Besucher und der Plattform-Administrator bekommen weder Gewinn noch Einkaufspreise (Test `test/gewinn.test.js`).
- **Beispielfirma** auf Knopfdruck, mit 24 erfundenen Kunden über 11 Monate. Gedacht zum Zeigen. E-Mails werden dort nie verschickt.

## Was es (noch) nicht kann

- Keine Teillieferungen: Je Auftrag gibt es eine Entnahme und einen Lieferschein. Abgelehnte Ware wird nicht automatisch zurückgebucht.
- Vor dem Update auf Positionen wurde bei der Entnahme immer die älteste Charge eingetragen. Für diese alten Lieferungen ist die Zuordnung zu Kunden bei einem Rückruf nicht sicher; wo eine Charge dadurch überzogen ist, steht auf der Rückrufliste ein Hinweis.
- Keine E-Rechnung (ZUGFeRD/XRechnung) und kein automatischer Bankabgleich. Zahlungen und Teilzahlungen bucht man mit „Zahlung buchen“.
- Der Rohgewinn enthält keine Löhne, Miete, Fracht oder Mahngebühren. Der Einkaufspreis gilt je Artikel ab einem Tag, nicht je Charge.
- Kein Logo-Upload.
- Tourenplanung: Kilometer und Zeiten sind Schätzwerte aus den Postleitzahlen, ohne Verkehr, Fähren und genaue Straße. Je Fahrzeug und Tag eine Tour, höchstens 200 Kunden je Tag, nur Deutschland. Gewicht und Volumen werden nicht geprüft, nur Packstücke.
- Urlaub nur in ganzen Tagen, ohne Resturlaub aus dem Vorjahr und ohne Feiertage einzelner Bundesländer. Eine Krankmeldung im Urlaub schreibt keine Urlaubstage gut.
- Tausch und Anträge lösen noch keine Benachrichtigung aus, sie erscheinen als Zahl im Schichtplan.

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

### KI-Assistent einschalten

Der Dienst ist Claude von Anthropic. Er wird nach Verbrauch bezahlt, das Guthaben kauft man vorab in der Claude Console (platform.claude.com).

1. In der Claude Console einen API-Schlüssel anlegen.
2. Auf dem Server `bash scripts/ki-schluessel.sh` ausführen und den Schlüssel einfügen. Die Eingabe bleibt unsichtbar.
3. Vorschläge mit erfundenen Anfragen prüfen (kostet etwas Guthaben): `docker compose exec app node src/ki-probe.js`
4. In Company OS den Punkt „KI-Assistent“ öffnen und einschalten.

**Datenschutz:**

- Ohne Freigabe funktioniert der Dienst nur in Beispiel- und Musterfirmen. Echte Firmen gibt der Administrator unter „Administration“ einzeln frei, wenn Vertrag, Verarbeitung in den USA und Datenschutzerklärung geprüft sind.
- Gesendet werden der Text der Anfrage, Artikel und Leistungen ohne Preise, der freie Bestand und der Stand der letzten Belege des Kunden. Bekannte Kontaktdaten sowie erkennbare Namen, Adressen, Telefonnummern, E-Mail-Adressen und IBAN werden vorher ersetzt. Das erkennt nicht jeden Namen, deshalb zeigt „Zeigen, was gesendet wird“ den Text vorher an.
- Company OS speichert zu jedem Aufruf nur Zeitpunkt, Kunde, Verbrauch und Kosten, nicht die Texte. Das voreingestellte Modell verlangt beim Anbieter eine Aufbewahrung von 30 Tagen.

**Kosten:** `AI_MONTHLY_LIMIT_USD` begrenzt die Ausgaben je Firma und Monat (Voreinstellung 10 US-Dollar). `AI_MODEL` wählt ein anderes Modell.

## Datensicherung

- Der Dienst `backup` sichert die Datenbank jede Nacht um 2 Uhr nach `./backups/` und behält 30 Tage.
- Zusätzlich lässt sich eine **verschlüsselte Kopie außerhalb des Servers** einschalten (restic auf eine Hetzner Storage Box). Aufbewahrt werden 14 Tage, 8 Wochen und 6 Monate.
- Einmal je Woche spielt der Dienst die letzte Kopie zur Probe in eine Wegwerf-Datenbank zurück und prüft sie.
- Unter „Administration“ steht, wann die letzte Sicherung und die letzte Probe gelungen sind.

**Kopie außerhalb des Servers einrichten** (einmalig, die Storage Box BX11 mit 1 TB kostete im Dezember 2026 3,20 € netto im Monat):

1. In der Hetzner Console eine Storage Box bestellen und dort „SSH-Support“ einschalten. Automatische Snapshots ebenfalls einschalten: Sie schützen die Kopien, falls jemand den Server übernimmt und dort löscht.
2. Auf dem Server `bash deploy/sicherung-einrichten.sh u123456` ausführen (Benutzername der Storage Box) und deren Passwort eingeben.
3. Den angezeigten Wiederherstellungsschlüssel im Passwort-Manager speichern. Ohne ihn kann niemand die Kopie öffnen.
- Schulungsvideos liegen im Volume `media` und werden nach `./backups/media/` kopiert. Dort bleiben sie auch nach dem Löschen in der Anwendung.
- Ist die Kopie außerhalb des Servers eingerichtet, gehen die Videos ebenfalls verschlüsselt dorthin. Zurückholen: `docker compose cp backups/media/. app:/media/`.

**Wiederherstellen:**

```bash
bash deploy/wiederherstellen.sh                              # Sicherungen anzeigen
bash deploy/wiederherstellen.sh cos-2026-12-22-020000.dump   # Datei aus ./backups
bash deploy/wiederherstellen.sh extern                       # neueste Kopie von außerhalb
bash deploy/wiederherstellen.sh extern:1a2b3c4d              # bestimmte Kopie von außerhalb
```

Der bisherige Stand bleibt als Datenbank `cos_alt_…` erhalten. Ist alles in Ordnung, diese alte Kopie löschen: `docker compose exec db dropdb -U cos cos_alt_…`. Nach einer Wiederherstellung müssen Löschungen nach Art. 17 DSGVO, die nach dem Zeitpunkt der Sicherung erfolgt sind, erneut ausgeführt werden.

**Der Server ist ganz weg:** neuen Server wie oben einrichten, `deploy/sicherung-einrichten.sh` mit derselben Storage Box ausführen und den gespeicherten Schlüssel eingeben. Das Skript zeigt dann alle Kopien. Die letzte vor dem Ausfall mit `deploy/wiederherstellen.sh extern:<ID>` zurückspielen, nicht einfach die neueste, denn der neue Server sichert sich auch schon.

## Aktualisieren

```bash
cd /opt/company-os && git fetch
git show <commit>:scripts/update.sh > /root/update.sh && bash /root/update.sh <commit>
```

Das Skript sichert zuerst die Datenbank, prüft die neue Version und stellt bei einem Fehler Code und Daten wieder her. Danach steht der Server fest auf diesem Commit; für ein späteres `git pull` vorher `git checkout main`. Es immer aus der neuen Version nehmen, wie oben, denn die kann neue Dienste mitbringen.

Datenbank-Änderungen laufen beim Start automatisch (`db/*.sql`, jede Datei genau einmal).

## Verwaltung über die Kommandozeile

```bash
docker compose exec app node src/cli.js create-admin name@firma.de "Name"   # Administrator anlegen
docker compose exec app node src/cli.js reset-password name@firma.de         # Startpasswort neu setzen
```

## Sicherheit

- Passwörter werden mit scrypt gehasht. Sitzungen liegen nur als Hash in der Datenbank. Das Cookie ist `HttpOnly`, `Secure` und `SameSite=Strict`.
- Passwort raten: Nach 5 falschen Versuchen ist der Absender für diesen Zugang 15 Minuten gesperrt, andere kommen weiter hinein. Nach 50 Versuchen von verschiedenen Absendern ist der Zugang selbst 15 Minuten gesperrt. Falsche Zwei-Faktor-Codes sind ebenso begrenzt, und jeder Code gilt nur einmal.
- Die Anmeldung verrät nicht, ob es eine E-Mail-Adresse gibt.
- Ändernde Anfragen brauchen einen eigenen Header (Schutz gegen CSRF). Content-Security-Policy, HSTS und X-Frame-Options sind gesetzt.
- Jede Abfrage ist auf die Firma der Sitzung beschränkt. Das prüfen die Tests `test/flow.test.js` und `test/sicherheit.test.js`, für das Kundenportal `test/portal.test.js`.
- Öffnet der Administrator eine fremde Firma, steht das in deren Änderungsprotokoll.
- Die Datenbank ist nur im internen Docker-Netz erreichbar, das keinen Weg ins Internet hat. Die Container laufen ohne besondere Rechte.
- `bash deploy/server-absichern.sh` richtet den Server ein: Sperre bei falschen SSH-Passwörtern, automatische Sicherheitsupdates, Firewall, Dateirechte. Mit `--nur-schluessel` ist SSH danach nur noch mit hinterlegtem Schlüssel möglich. Das greift erst, wenn sich root in den letzten 7 Tagen einmal mit Schlüssel angemeldet hat.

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
| `src/nachbestellung.js` | Bestand je Artikel, Bestellvorschläge, Freigabe |
| `src/portal.js`, `public/portal.*` | Kundenportal |
| `src/regal.js` | Vermietete Regalplätze: Verträge, Belegung, Monatsmiete |
| `src/ablauf.js` | Warnung vor ablaufender Ware, Ausbuchung |
| `src/import.js`, `src/csv.js` | Aufträge einlesen, CSV |
| `src/chatbot.js` | Website-Chatbot |
| `src/ki-zugang.js` | KI-Zugang: Sperren, Limit, Verbrauch |
| `src/ki.js`, `src/ki-probe.js` | KI-Assistent und Probe mit echtem Schlüssel |
| `src/team.js`, `src/team-regeln.js` | Schichtplan, Tausch, Abwesenheiten, Rechenregeln |
| `src/schulung.js` | Schulungen und Videos |
| `public/team.js`, `public/team.css` | Oberfläche dafür, auch für die Handy-App: `CosTeam.render(el, ctx)` |
| `src/auth.js` | Passwörter und TOTP |
| `src/demo.js` | Beispielfirma |
| `src/render.js` | Belege und Formular |
| `public/` | Oberfläche |
| `db/` | Datenbankschema |
