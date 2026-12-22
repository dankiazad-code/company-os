#!/bin/bash
# Aktualisiert Company OS auf dem Server auf einen bestimmten Stand:
#   bash update.sh <commit>
# Immer das Skript aus der neuen Version nehmen, denn die kann neue Dienste mitbringen:
#   cd /opt/company-os && git fetch && git show <commit>:scripts/update.sh > /root/update.sh && bash /root/update.sh <commit>
# Ablauf: Datenbank sichern und Sicherung prüfen, neue Version bauen, starten, Erreichbarkeit prüfen.
# Startet die neue Version nicht, kommen alter Code und gesicherte Datenbank automatisch zurück.
set -euo pipefail
ZIEL="${1:?Bitte den Commit angeben}"
cd "${COS_DIR:-/opt/company-os}"
ALT=$(git rev-parse HEAD)
SICHERUNG="backups/vor-update-$(date +%Y-%m-%d-%H%M%S).dump"

gesund() {
  for _ in $(seq 1 40); do
    docker compose exec -T caddy wget -qO- http://app:3000/healthz >/dev/null 2>&1 && return 0
    sleep 3
  done
  return 1
}
zurueck() {
  trap - ERR
  echo "FEHLER: Die neue Version startet nicht. Der alte Stand wird wiederhergestellt."
  docker compose logs --tail 30 app || true
  docker compose stop app
  docker compose exec -T db psql -q -U cos -d postgres -c 'DROP DATABASE cos WITH (FORCE)' -c 'CREATE DATABASE cos OWNER cos'
  docker compose exec -T db pg_restore -U cos -d cos --exit-on-error < "$SICHERUNG"
  git checkout -q --detach "$ALT"
  docker compose up -d --build --remove-orphans
  if gesund; then echo "Der alte Stand läuft wieder. Es ist nichts verloren gegangen."; else echo "ACHTUNG: Auch der alte Stand antwortet nicht. Sicherung: $PWD/$SICHERUNG"; fi
  exit 1
}

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then echo "ABBRUCH: Auf dem Server wurden Dateien von Hand geändert. Es wurde nichts verändert."; git status --short; exit 1; fi
git cat-file -e "$ZIEL^{commit}" 2>/dev/null || { echo "ABBRUCH: Die neue Version wurde nicht gefunden. Es wurde nichts verändert."; exit 1; }

echo "1/4 Datenbank sichern"
mkdir -p backups
docker compose exec -T db pg_dump -Fc -U cos cos > "$SICHERUNG"
chmod 600 "$SICHERUNG"
docker compose exec -T db pg_restore -l < "$SICHERUNG" | grep -c 'TABLE DATA' >/dev/null || { echo "ABBRUCH: Die Sicherung ist nicht lesbar. Es wurde nichts verändert."; exit 1; }
echo "    gesichert: $PWD/$SICHERUNG ($(du -h "$SICHERUNG" | cut -f1))"

echo "2/4 Neue Version bauen (die alte läuft weiter)"
git checkout -q --detach "$ZIEL"
if ! docker compose build -q; then git checkout -q --detach "$ALT"; echo "ABBRUCH: Der Bau ist fehlgeschlagen. Die alte Version läuft unverändert weiter."; exit 1; fi

echo "3/4 Neue Version starten"
trap zurueck ERR
docker compose stop app
docker compose up -d --remove-orphans

echo "4/4 Prüfen, ob sie antwortet"
gesund || zurueck
trap - ERR
echo "FERTIG: Company OS läuft in der neuen Version $(git rev-parse --short HEAD)."
