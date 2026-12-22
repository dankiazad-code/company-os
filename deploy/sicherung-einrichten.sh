#!/bin/bash
# Richtet die verschlüsselte Sicherung außerhalb des Servers ein (Hetzner Storage Box).
# Auf dem Server als root:   bash /opt/company-os/deploy/sicherung-einrichten.sh u123456
# Gefragt wird einmal nach dem Passwort der Storage Box. Es wird nicht gespeichert, danach gilt ein eigener Schlüssel.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
USER_="${1:-}"; HOST="${2:-$USER_.your-storagebox.de}"; PORT="${3:-23}"
[[ "$USER_" =~ ^[A-Za-z0-9_-]+$ && "$HOST" =~ ^[A-Za-z0-9.-]+$ && "$PORT" =~ ^[0-9]+$ ]] || { echo "Aufruf: $0 <Benutzer der Storage Box, z. B. u123456>"; exit 1; }
[ -f .env ] || { echo "Die Datei .env fehlt. Bitte im Ordner von Company OS ausführen."; exit 1; }

mkdir -p offsite
[ -f offsite/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -C company-os-sicherung -f offsite/id_ed25519
if [ ! -s offsite/known_hosts ]; then
  ssh-keyscan -p "$PORT" -t ed25519 "$HOST" > offsite/known_hosts 2>/dev/null || true
  [ -s offsite/known_hosts ] || { rm -f offsite/known_hosts; echo "Die Storage Box $HOST antwortet nicht. Ist „SSH-Support“ in der Hetzner Console eingeschaltet?"; exit 1; }
  echo "Kennung der Storage Box (Vergleich: docs.hetzner.com, Storage Box, SSH):"
  ssh-keygen -lf offsite/known_hosts
fi
SSH=(ssh -p "$PORT" -o UserKnownHostsFile=offsite/known_hosts -o StrictHostKeyChecking=yes)
if ! "${SSH[@]}" -n -i offsite/id_ed25519 -o BatchMode=yes "$USER_@$HOST" ls >/dev/null 2>&1; then
  echo "Bitte jetzt das Passwort der Storage Box eingeben (die Eingabe bleibt unsichtbar):"
  "${SSH[@]}" "$USER_@$HOST" install-ssh-key < offsite/id_ed25519.pub
  "${SSH[@]}" -n -i offsite/id_ed25519 -o BatchMode=yes "$USER_@$HOST" ls >/dev/null || { echo "Die Anmeldung mit dem Schlüssel klappt nicht."; exit 1; }
fi

setze() { grep -v "^$1=" .env > .env.neu || true; printf '%s=%s\n' "$1" "$2" >> .env.neu; chmod 600 .env.neu; mv .env.neu .env; }
KEY=$(sed -n 's/^OFFSITE_PASSWORD=//p' .env | tail -1)
NEU=0
if [ -z "$KEY" ]; then
  read -rsp "Vorhandener Wiederherstellungsschlüssel (beim ersten Einrichten einfach Enter): " KEY; echo
  if [ -z "$KEY" ]; then KEY=$(openssl rand -hex 24); NEU=1; else NEU=vorhanden; fi
  [[ "$KEY" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Der Schlüssel enthält unerwartete Zeichen."; exit 1; }
  setze OFFSITE_PASSWORD "$KEY"
fi
setze OFFSITE_REPO "sftp:$USER_@$HOST:company-os"
setze OFFSITE_PORT "$PORT"

docker compose up -d --build backup
if [ "$NEU" = vorhanden ]; then
  docker compose exec -T backup sh /sichern.sh liste
  echo "Verbunden. Zum Zurückspielen die ID der letzten richtigen Kopie nehmen:"
  echo "    bash deploy/wiederherstellen.sh extern:<ID>"
  exit 0
fi
echo "Erste Kopie wird übertragen und zur Probe zurückgespielt …"
docker compose exec -T backup sh /sichern.sh jetzt
docker compose exec -T backup sh /sichern.sh probe
echo
echo "FERTIG. Die Sicherung läuft ab jetzt jede Nacht auch außerhalb des Servers."
if [ "$NEU" = 1 ]; then
  echo
  echo "WICHTIG: Diesen Wiederherstellungsschlüssel jetzt im Passwort-Manager speichern."
  echo "Ist der Server weg und der Schlüssel auch, kann niemand die Kopie öffnen:"
  echo
  echo "    $KEY"
  echo
fi
