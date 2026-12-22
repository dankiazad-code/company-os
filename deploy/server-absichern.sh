#!/bin/bash
# Sichert den Ubuntu-Server ab. Kann beliebig oft laufen.
#   bash deploy/server-absichern.sh                     Sperre bei Passwort-Raten, automatische Updates, Firewall, Dateirechte
#   bash deploy/server-absichern.sh --nur-schluessel    zusätzlich: SSH nur noch mit Schlüssel, nie mehr mit Passwort
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "Bitte als root ausführen."; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -q && apt-get install -yq fail2ban python3-systemd unattended-upgrades ufw openssl

# Nach 5 falschen SSH-Passwörtern ist der Absender 1 Stunde gesperrt, bei Wiederholung länger
cat > /etc/fail2ban/jail.d/company-os.local <<'C'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
C
systemctl enable --now fail2ban && systemctl restart fail2ban

# Sicherheitsupdates von selbst; falls nötig Neustart um 4:30 Uhr, nach der Sicherung um 2 Uhr
cat > /etc/apt/apt.conf.d/52company-os <<'C'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
C
systemctl enable --now unattended-upgrades

ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable

D=/etc/ssh/sshd_config.d
printf 'MaxAuthTries 4\nLoginGraceTime 30\nX11Forwarding no\n' > "$D/00-company-os.conf"
if [ "${1:-}" = --nur-schluessel ]; then
  # Passwörter erst abschalten, wenn eine Anmeldung mit Schlüssel nachweislich geklappt hat, sonst droht das Aussperren.
  # Einmal gesetzt, bleibt die Einstellung bei späteren Läufen bestehen.
  if [ -f /root/.ssh/authorized_keys ]; then chown root:root /root/.ssh /root/.ssh/authorized_keys; chmod 700 /root/.ssh; chmod 600 /root/.ssh/authorized_keys; fi
  if journalctl -q -u ssh --since "-7 days" --no-pager | grep -c 'Accepted publickey for root' >/dev/null; then
    printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' > "$D/01-company-os-schluessel.conf"
  else echo "In den letzten 7 Tagen hat sich root nicht mit einem Schlüssel angemeldet. Bitte zuerst so anmelden und dann erneut ausführen. Bis dahin bleibt das Passwort erlaubt."; fi
fi
install -d -m 755 /run/sshd
sshd -t || { rm -f "$D"/0[01]-company-os*.conf; echo "Die SSH-Einstellungen sind fehlerhaft und wurden zurückgenommen."; exit 1; }
systemctl try-reload-or-restart ssh   # läuft SSH noch nicht (Start erst bei der ersten Verbindung), gibt es nichts neu zu laden

# Zugangsdaten und Sicherungen nur für root lesbar
if [ -f .env ]; then chmod 600 .env; fi
mkdir -p backups && chmod 700 backups && find backups -type f -exec chmod 600 {} +
# Das Startpasswort steht nach der ersten Anmeldung nur noch unnötig herum
if [ -f .env ] && [ "$(docker compose exec -T db psql -U cos -d cos -Atc 'SELECT bool_and(NOT must_change_pw) FROM users WHERE is_platform_admin' 2>/dev/null)" = t ]; then
  sed -i 's/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=/' .env
  if [ -f /root/company-os-setup.sh ]; then sed -i 's/^\( *ADMIN_PASSWORD=\)"[^"]*"/\1"(entfernt)"/' /root/company-os-setup.sh; fi
fi

echo "FERTIG. SSH-Anmeldung:"; sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|maxauthtries) '
