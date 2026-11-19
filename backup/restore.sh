#!/usr/bin/env bash
# Restore an encrypted backup into DATABASE_URL, then the matching attachments archive.
# Usage: restore.sh <networthless-STAMP.dump.age> <age-identity-file>
# Destructive: pg_restore --clean drops and recreates objects. Requires RESTORE_CONFIRM=yes.
set -uo pipefail

DUMP="${1:-}"
IDENT="${2:-}"
if [ -z "$DUMP" ] || [ -z "$IDENT" ]; then
  echo "usage: restore.sh <file.dump.age> <identity-file>" >&2
  exit 2
fi

die() { echo "restore: $*" >&2; exit 1; }

[ "${RESTORE_CONFIRM:-}" = "yes" ] || die "this overwrites the database. Set RESTORE_CONFIRM=yes to continue."
[ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL is not set"
[ -f "$DUMP" ] || die "no such file: $DUMP"
[ -f "$IDENT" ] || die "no such identity file: $IDENT"
[ -f "$DUMP.sha256" ] || die "missing checksum file: $DUMP.sha256"

# 1. Checksum of the encrypted file. Stop on mismatch before decrypting anything.
(cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP.sha256")") || die "checksum mismatch for $DUMP"

# 2. Database: decrypt into pg_restore on stdin. No plaintext dump on disk.
echo "restore: database from $DUMP"
if ! age -d -i "$IDENT" "$DUMP" | pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$DATABASE_URL"; then
  die "pg_restore failed"
fi

# 3. Attachments: companion archive with the same stamp, if one exists.
BASE="$(basename "$DUMP")"
STAMP="${BASE#networthless-}"
STAMP="${STAMP%.dump.age}"
ATTACH="$(dirname "$DUMP")/networthless-attachments-$STAMP.tar.gz.age"
ATTACH_ROOT="$(dirname "${ATTACHMENTS_DIR:-/data/attachments}")"

if [ -f "$ATTACH" ]; then
  [ -f "$ATTACH.sha256" ] || die "missing checksum file: $ATTACH.sha256"
  (cd "$(dirname "$ATTACH")" && sha256sum -c "$(basename "$ATTACH.sha256")") || die "checksum mismatch for $ATTACH"
  echo "restore: attachments into $ATTACH_ROOT"
  mkdir -p "$ATTACH_ROOT" || die "cannot create $ATTACH_ROOT"
  age -d -i "$IDENT" "$ATTACH" | tar -xzf - -C "$ATTACH_ROOT" || die "attachment extract failed"
else
  echo "restore: no attachments archive for stamp $STAMP, database only"
fi

echo "restore: done. Start the app; it runs migrations on start (no-op for a restored schema)."
exit 0
