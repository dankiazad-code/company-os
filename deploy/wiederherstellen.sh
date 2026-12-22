#!/bin/bash
# Spielt eine Sicherung zurück. Der bisherige Stand bleibt als eigene Datenbank erhalten.
#   bash deploy/wiederherstellen.sh                          vorhandene Sicherungen zeigen
#   bash deploy/wiederherstellen.sh cos-2026-12-22-020000.dump   Datei aus ./backups
#   bash deploy/wiederherstellen.sh extern                   neueste Kopie von außerhalb des Servers
#   bash deploy/wiederherstellen.sh extern:1a2b3c4d          eine bestimmte Kopie von außerhalb (ID aus der Liste)
set -euo pipefail
cd "$(dirname "$0")/.."
S=(docker compose exec -T backup sh /sichern.sh)
if [ -z "${1:-}" ]; then "${S[@]}" liste; exit 0; fi
trap 'docker compose start app' EXIT
docker compose stop app
"${S[@]}" zurueck "$1"
