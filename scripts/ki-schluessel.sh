#!/bin/bash
# Trägt den API-Schlüssel für den KI-Dienst verdeckt in die .env ein und startet Company OS neu.
# Aufruf auf dem Server:  bash /opt/company-os/scripts/ki-schluessel.sh
# Entfernen:              bash /opt/company-os/scripts/ki-schluessel.sh --entfernen
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Die Datei .env fehlt in $(pwd)."; exit 1; }
KEY=""
if [ "${1:-}" != "--entfernen" ]; then
  echo "Bitte den Schlüssel aus der Claude Console einfügen und Enter drücken."
  echo "Die Eingabe bleibt unsichtbar."
  IFS= read -rs KEY || true
  KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
  echo
  if ! [[ "$KEY" =~ ^sk-ant-[A-Za-z0-9_-]{20,}$ ]]; then echo "Das sieht nicht nach einem Schlüssel aus (er beginnt mit sk-ant-). Es wurde nichts geändert."; exit 1; fi
fi
umask 077
TMP="$(mktemp .env.XXXXXX)"
trap 'rm -f "$TMP"' EXIT
grep -v '^ANTHROPIC_API_KEY=' .env > "$TMP" || true
[ -z "$(tail -c1 "$TMP")" ] || echo >> "$TMP"
printf 'ANTHROPIC_API_KEY=%s\n' "$KEY" >> "$TMP"
mv "$TMP" .env
trap - EXIT
docker compose up -d app
if [ -n "$KEY" ]; then echo "Fertig. Der KI-Zugang ist eingerichtet."; else echo "Fertig. Der KI-Zugang ist entfernt."; fi
