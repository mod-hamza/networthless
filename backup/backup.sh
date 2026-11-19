#!/usr/bin/env bash
# Encrypted Postgres + attachments backup.
# Usage: backup.sh [run|now]   ("run" is used by cron, "now" for a manual run; both behave the same)
#
# Output in $BACKUP_DIR (default /backups):
#   networthless-<STAMP>.dump.age            pg_dump -Fc, encrypted with age
#   networthless-attachments-<STAMP>.tar.gz.age   attachments dir, if mounted
#   <each file>.sha256                         sha256sum of the encrypted file
# Every run, success or failure, writes one row to backup_run.
set -uo pipefail

MODE="${1:-run}"
case "$MODE" in
  run|now) ;;
  *) echo "usage: backup.sh [run|now]" >&2; exit 2 ;;
esac

BACKUP_DIR="${BACKUP_DIR:-/backups}"
TMP_DIR="$BACKUP_DIR/tmp"
ATTACH_DIR="${ATTACHMENTS_DIR:-/data/attachments}"
RETAIN_DAILY=7
RETAIN_WEEKLY=4
RETAIN_MONTHLY=6

STAMP="$(date -u +%Y%m%d-%H%M%S)"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
DUMP_NAME="networthless-$STAMP.dump.age"
ATTACH_NAME="networthless-attachments-$STAMP.tar.gz.age"

log() { echo "backup[$(date -u +%H:%M:%S)] $*"; }

# record_run STATUS PATH SIZE_BYTES ERROR
# Values go through psql variables, never into the SQL text.
record_run() {
  if [ -z "${DATABASE_URL:-}" ]; then
    log "WARN cannot write backup_run: DATABASE_URL not set"
    return 0
  fi
  if ! psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 \
      -v st="$1" -v p="$2" -v sz="$3" -v err="$4" -v started="$STARTED_AT" <<'SQL'
INSERT INTO backup_run (id, status, path, size_bytes, error, started_at, finished_at)
VALUES (gen_random_uuid(), :'st', NULLIF(:'p', ''), NULLIF(:'sz', '')::bigint, NULLIF(:'err', ''), :'started'::timestamptz, now());
SQL
  then
    log "WARN could not write backup_run row"
  fi
}

fail() {
  log "FAILED: $*"
  record_run failed "" "" "$*"
  rm -f "$TMP_DIR"/networthless-*
  exit 1
}

[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || fail "BACKUP_AGE_RECIPIENT is not set"
[ -n "${DATABASE_URL:-}" ] || fail "DATABASE_URL is not set"
command -v age >/dev/null || fail "age binary missing"

# Recipients: comma-separated age public keys (age1...).
RECIP_ARGS=()
IFS=',' read -r -a RECIPS <<< "$BACKUP_AGE_RECIPIENT"
for r in "${RECIPS[@]}"; do
  r="${r//[[:space:]]/}"
  [ -n "$r" ] && RECIP_ARGS+=(-r "$r")
done
[ "${#RECIP_ARGS[@]}" -gt 0 ] || fail "BACKUP_AGE_RECIPIENT has no usable key"

mkdir -p "$TMP_DIR" || fail "cannot create $TMP_DIR"
rm -f "$TMP_DIR"/networthless-*   # partial output from a crashed run

# 1. Database: pg_dump custom format, piped straight into age so no plaintext dump touches disk.
log "dump -> $DUMP_NAME"
if ! pg_dump --format=custom --dbname="$DATABASE_URL" | age "${RECIP_ARGS[@]}" -o "$TMP_DIR/$DUMP_NAME"; then
  fail "pg_dump or encryption failed"
fi

# 2. Attachments: only when the volume is mounted. Streamed through tar and age, no plaintext archive.
HAVE_ATTACH=0
if [ -d "$ATTACH_DIR" ]; then
  log "attachments -> $ATTACH_NAME"
  if ! tar -C "$(dirname "$ATTACH_DIR")" -czf - "$(basename "$ATTACH_DIR")" \
      | age "${RECIP_ARGS[@]}" -o "$TMP_DIR/$ATTACH_NAME"; then
    fail "attachment archive or encryption failed"
  fi
  HAVE_ATTACH=1
else
  log "attachments dir $ATTACH_DIR not mounted, skipping"
fi

# 3. Checksums, then move the complete set into place. Readers never see a half-written set.
(
  cd "$TMP_DIR" || exit 1
  for f in networthless-*.age; do
    sha256sum "$f" > "$f.sha256" || exit 1
  done
) || fail "checksum failed"

SIZE=0
for f in "$TMP_DIR"/networthless-*; do
  mv -f "$f" "$BACKUP_DIR/" || fail "could not move $(basename "$f") into $BACKUP_DIR"
  SIZE=$((SIZE + $(wc -c < "$BACKUP_DIR/$(basename "$f")")))
done

# 4. Retention, by the timestamp in the filename.
#    Daily: newest backup of each of the last 7 days.
#    Weekly: newest backup of each of the last 4 Sundays that have one.
#    Monthly: newest backup of each of the last 6 months that have one (day 01 only).
prune() {
  local -A keep=()
  local -a stamps=()
  local f name s
  for f in "$BACKUP_DIR"/networthless-*.dump.age; do
    [ -e "$f" ] || continue
    name="$(basename "$f")"
    s="${name#networthless-}"
    s="${s%.dump.age}"
    stamps+=("$s")
  done
  [ "${#stamps[@]}" -gt 0 ] || return 0

  local -a sorted=()
  mapfile -t sorted < <(printf '%s\n' "${stamps[@]}" | sort -r)

  local n_days=0 n_weeks=0 n_months=0 last_day="" last_week="" last_month=""
  for s in "${sorted[@]}"; do
    local d="${s:0:8}" y m dd wd
    y="${d:0:4}"; m="${d:4:2}"; dd="${d:6:2}"
    if [ "$d" != "$last_day" ]; then
      last_day="$d"
      n_days=$((n_days + 1))
      [ "$n_days" -le "$RETAIN_DAILY" ] && keep["$s"]=1
    fi
    wd="$(date -u -d "$y-$m-$dd" +%w)"
    if [ "$wd" = "0" ] && [ "$d" != "$last_week" ]; then
      last_week="$d"
      n_weeks=$((n_weeks + 1))
      [ "$n_weeks" -le "$RETAIN_WEEKLY" ] && keep["$s"]=1
    fi
    if [ "$dd" = "01" ] && [ "${d:0:6}" != "$last_month" ]; then
      last_month="${d:0:6}"
      n_months=$((n_months + 1))
      [ "$n_months" -le "$RETAIN_MONTHLY" ] && keep["$s"]=1
    fi
  done

  for f in "$BACKUP_DIR"/networthless-*; do
    [ -e "$f" ] || continue
    name="$(basename "$f")"
    s="$(printf '%s' "$name" | sed -E 's/.*-([0-9]{8}-[0-9]{6})\..*/\1/')"
    if [ -z "${keep[$s]:-}" ]; then
      log "prune $name"
      rm -f "$f"
    fi
  done
}
prune || log "WARN retention step failed"

record_run succeeded "$BACKUP_DIR/$DUMP_NAME" "$SIZE" ""
log "ok: $DUMP_NAME (${SIZE} bytes total$([ "$HAVE_ATTACH" = 1 ] && echo ", with attachments"))"
exit 0
