#!/bin/sh
# Datensicherung von Company OS.
#   dienst            läuft dauerhaft: Sicherung beim Start und jede Nacht um 2 Uhr, Probe einmal je Woche
#   jetzt             sofort sichern (auf dem Server und, wenn eingerichtet, außerhalb)
#   probe             letzte Sicherung in eine Wegwerf-Datenbank zurückspielen und prüfen
#   liste             vorhandene Sicherungen zeigen
#   zurueck <was>     Datenbank ersetzen; <was> = Dateiname aus ./backups, "extern" (neueste Kopie von außerhalb) oder "extern:<ID>" aus der Liste
# Dateien: /backups/cos-JJJJ-MM-TT-HHMMSS.dump. Ältere als KEEP_DAYS Tage werden entfernt, die neueste bleibt immer.
set -u
umask 077
KEEP_DAYS="${KEEP_DAYS:-30}"
DIR="${BACKUP_DIR:-/backups}"
DB="${PGDATABASE:-cos}"
REPO="${OFFSITE_REPO:-}"
PROBE_DB="cos_probe"
MEDIA="${MEDIA_DIR:-/media}"

say() { echo "[sicherung] $(date '+%F %T') $*"; }

# Stand für die Seite „Administration“. Fehlt die Tabelle noch (allererster Start), ist das kein Fehler.
status() { # art, true|false, text
  psql -qX -d "$DB" -v ON_ERROR_STOP=1 -v k="$1" -v ok="$2" -v i="$3" >/dev/null 2>&1 <<'SQL' || true
INSERT INTO backup_status(kind, ok, info, last_run, last_ok) VALUES (:'k', :'ok'::boolean, :'i', now(), CASE WHEN :'ok'::boolean THEN now() END)
ON CONFLICT (kind) DO UPDATE SET ok=EXCLUDED.ok, info=EXCLUDED.info, last_run=EXCLUDED.last_run, last_ok=COALESCE(EXCLUDED.last_ok, backup_status.last_ok);
SQL
}

newest() { ls -1 "$DIR"/cos-*.dump 2>/dev/null | sort | tail -1; }
size() { du -h "$1" | cut -f1; }

lokal() {
  f="$DIR/cos-$(date +%Y-%m-%d-%H%M%S).dump"
  if pg_dump -d "$DB" -Fc -f "$f.tmp" && pg_restore -l "$f.tmp" >/dev/null; then
    mv "$f.tmp" "$f"
    say "gesichert: $f ($(size "$f"))"
    status lokal true "Größe $(size "$f")"
    find "$DIR" \( -name 'cos-*.dump' -o -name 'vor-update-*.dump' \) -mtime "+$KEEP_DAYS" ! -path "$f" -exec rm -f {} \;
    # Schulungsvideos ändern sich nie, deshalb nur neue kopieren
    if [ -d "$MEDIA" ] && ! { mkdir -p "$DIR/media" && cp -ru "$MEDIA/." "$DIR/media/"; }; then
      say "FEHLER beim Sichern der Schulungsvideos" >&2
      status lokal false "Die Datenbank ist gesichert, die Schulungsvideos nicht. Einzelheiten: docker compose logs backup"
      return 1
    fi
  else
    rm -f "$f.tmp"
    say "FEHLER bei der Sicherung auf dem Server" >&2
    status lokal false "Die Sicherung ist fehlgeschlagen. Einzelheiten: docker compose logs backup"
    return 1
  fi
}

r() {
  case "$REPO" in
    sftp:*) restic -r "$REPO" -o "sftp.args=-p ${OFFSITE_PORT:-23} -i /offsite/id_ed25519 -o UserKnownHostsFile=/offsite/known_hosts -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=20" "$@" ;;
    *) restic -r "$REPO" "$@" ;;
  esac
}

# Verschlüsselte Kopie. Rückgabecode 10 von „restic cat config“ heißt: Ablage gibt es noch nicht.
extern() {
  [ -n "$REPO" ] || return 0
  f=$(newest); [ -n "$f" ] || return 1
  r cat config >/dev/null 2>&1; rc=$?
  if [ "$rc" = 10 ]; then r init >/dev/null && rc=0; fi
  if [ "$rc" = 0 ]; then r unlock >/dev/null 2>&1; r backup -q --host company-os --tag taeglich --stdin --stdin-filename cos.dump < "$f"; rc=$?; fi
  # Videos unter eigenem Namen, damit „neueste Kopie“ immer die Datenbank meint
  if [ "$rc" = 0 ] && [ -n "$(ls -A "$MEDIA" 2>/dev/null)" ]; then r backup -q --host company-os-videos --tag taeglich "$MEDIA"; rc=$?; fi
  if [ "$rc" = 0 ]; then
    say "Kopie außerhalb des Servers gespeichert ($(size "$f"))"
    status extern true "Verschlüsselt übertragen, Größe $(size "$f")"
    r forget -q --host company-os --host company-os-videos --keep-last 10 --keep-daily 14 --keep-weekly 8 --keep-monthly 6 --prune || say "Hinweis: alte Kopien konnten nicht aufgeräumt werden" >&2
  else
    say "FEHLER bei der Kopie außerhalb des Servers (Code $rc)" >&2
    status extern false "Die Übertragung ist fehlgeschlagen. Einzelheiten: docker compose logs backup"
    return 1
  fi
}

# Spielt eine Sicherung in eine neue, leere Datenbank ein. $1 = Datenbank, $2 = Datei
einspielen() {
  psql -qX -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $1 WITH (FORCE)" -c "CREATE DATABASE $1" >/dev/null 2>&1 || return 1
  pg_restore -d "$1" --no-owner --exit-on-error "$2" || return 1
  [ "$(psql -AtqX -d "$1" -c 'SELECT count(*) > 0 FROM schema_version')" = t ]
}
wegwerfen() { psql -qX -d postgres -c "DROP DATABASE IF EXISTS $PROBE_DB WITH (FORCE)" >/dev/null 2>&1; }

holen() { # Kopie von außerhalb nach $1, $2 = ID (leer = neueste)
  [ -n "$REPO" ] || { say "Es ist keine Sicherung außerhalb des Servers eingerichtet." >&2; return 1; }
  r dump --host company-os "${2:-latest}" cos.dump > "$1"
}

probe() {
  t=$(mktemp -d); from="vom Server"; ok=true
  if [ -n "$REPO" ]; then
    from="von außerhalb des Servers"
    r check -q --read-data-subset=10% && holen "$t/p.dump" || ok=false
  else
    f=$(newest); [ -n "$f" ] && cp "$f" "$t/p.dump" || ok=false
  fi
  if $ok && einspielen "$PROBE_DB" "$t/p.dump"; then
    n=$(psql -AtqX -F ' ' -d "$PROBE_DB" -c "SELECT (SELECT count(*) FROM companies) || ' Firmen, ' || (SELECT count(*) FROM customers) || ' Kunden, ' || (SELECT count(*) FROM documents) || ' Belege'")
    say "Probe-Wiederherstellung $from gelungen: $n"
    status probe true "Kopie $from vollständig zurückgespielt: $n"
  else
    ok=false
    say "FEHLER bei der Probe-Wiederherstellung $from" >&2
    status probe false "Die Kopie $from ließ sich nicht zurückspielen. Einzelheiten: docker compose logs backup"
  fi
  wegwerfen; rm -rf "$t"
  $ok
}

# Die bisherige Datenbank wird nur umbenannt, nicht gelöscht. Erst wenn die Sicherung vollständig eingespielt ist, wird getauscht.
zurueck() {
  t=$(mktemp -d); src="$t/z.dump"
  case "${1:-}" in extern) id=latest ;; extern:*) id="${1#extern:}" ;; *) id="" ;; esac
  if [ -n "$id" ]; then holen "$src" "$id" || { rm -rf "$t"; return 1; }
  elif [ -n "${1:-}" ] && [ -f "$DIR/$(basename "$1")" ]; then cp "$DIR/$(basename "$1")" "$src"
  else say "Bitte eine Datei aus ./backups oder „extern“ angeben." >&2; rm -rf "$t"; return 1; fi
  old="cos_alt_$(date +%Y%m%d_%H%M%S)"
  if einspielen cos_neu "$src" && psql -qX -d postgres -v ON_ERROR_STOP=1 >/dev/null <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$DB', 'cos_neu') AND pid <> pg_backend_pid();
BEGIN;
ALTER DATABASE $DB RENAME TO $old;
ALTER DATABASE cos_neu RENAME TO $DB;
COMMIT;
SQL
  then say "Wiederhergestellt. Der vorherige Stand liegt noch als Datenbank $old bereit."; rc=0
  else say "FEHLER: Es wurde nichts verändert." >&2; psql -qX -d postgres -c 'DROP DATABASE IF EXISTS cos_neu WITH (FORCE)' >/dev/null 2>&1; rc=1; fi
  rm -rf "$t"; return $rc
}

case "${1:-dienst}" in
  jetzt) lokal; a=$?; extern; b=$?; [ $a = 0 ] && [ $b = 0 ] ;;
  probe) probe ;;
  liste) ls -lh "$DIR"/*.dump 2>/dev/null; [ -z "$REPO" ] || r snapshots ;;
  zurueck) zurueck "${2:-}" ;;
  dienst)
    trap 'exit 0' TERM INT
    # Eine Minute nach dem Start hat die Anwendung die Tabellen angelegt
    sleep "${START_DELAY:-60}" & wait $!
    lokal; extern; probe
    while :; do
      now=$(date +%s); next=$(date -d "$(date +%Y-%m-%d) 02:00" +%s)
      [ "$next" -le "$now" ] && next=$((next + 86400))
      sleep $((next - now)) & wait $!
      lokal; extern
      [ "$(date +%u)" = 7 ] && probe
    done ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
