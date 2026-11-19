#!/usr/bin/env bash
# Container start: validate config, write the cron schedule, run crond in the foreground.
set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  echo "backup: DATABASE_URL is not set" >&2
  exit 1
fi

if [ -z "${BACKUP_AGE_RECIPIENT:-}" ]; then
  echo "backup: BACKUP_AGE_RECIPIENT is not set. Refusing to start without an encryption key. See docs/BACKUP.md." >&2
  exit 1
fi

# Cron jobs do not inherit the container environment, so save it (quoted by bash) for the job.
umask 077
export -p > /backup/cron.env

# busybox crond reads 5-field schedules only. Check the field count so a typo fails here, not silently.
read -r -a fields <<< "${BACKUP_CRON}"
if [ "${#fields[@]}" -ne 5 ]; then
  echo "backup: BACKUP_CRON must have 5 fields, got: ${BACKUP_CRON}" >&2
  exit 1
fi

echo "${BACKUP_CRON} /bin/bash -c '. /backup/cron.env && /backup/backup.sh run' >> /proc/1/fd/1 2>&1" > /etc/crontabs/root

echo "backup: scheduled '${BACKUP_CRON}' (UTC). Retention 7 daily / 4 weekly / 6 monthly."
exec crond -f -l 8
