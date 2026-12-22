#!/bin/sh
# Sichert die Datenbank direkt beim Start und danach jede Nacht um 2 Uhr.
# Dateien: /backups/cos-JJJJ-MM-TT-HHMM.dump (pg_dump, komprimiert). Ältere als KEEP_DAYS Tage werden entfernt.
set -u
KEEP_DAYS="${KEEP_DAYS:-30}"

dump() {
  f="/backups/cos-$(date +%Y-%m-%d-%H%M).dump"
  if pg_dump -Fc -f "$f.tmp"; then
    mv "$f.tmp" "$f"
    echo "[backup] $(date '+%F %T') gesichert: $f ($(du -h "$f" | cut -f1))"
  else
    rm -f "$f.tmp"
    echo "[backup] $(date '+%F %T') FEHLER bei der Sicherung" >&2
  fi
  # Schulungsvideos ändern sich nie, deshalb nur neue kopieren
  if [ -d /media ]; then mkdir -p /backups/media && cp -au /media/. /backups/media/ || echo "[backup] FEHLER beim Sichern der Videos" >&2; fi
  find /backups -name 'cos-*.dump' -mtime "+$KEEP_DAYS" -exec rm -f {} \;
}

# Erste Sicherung eine Minute nach dem Start (dann hat die Anwendung die Tabellen angelegt)
sleep 60
dump
while true; do
  now=$(date +%s)
  next=$(date -d "$(date +%Y-%m-%d) 02:00" +%s 2>/dev/null || echo $((now + 86400)))
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  dump
done
