# syntax=docker/dockerfile:1
# Backup sidecar: pg_dump + age encryption + busybox crond. Postgres client tools come from the base image.
FROM postgres:16-alpine

RUN apk add --no-cache bash age tar

COPY entrypoint.sh backup.sh restore.sh /backup/
RUN chmod 0755 /backup/entrypoint.sh /backup/backup.sh /backup/restore.sh \
 && mkdir -p /backups /data/attachments

ENV BACKUP_CRON="0 3 * * *"

ENTRYPOINT ["/backup/entrypoint.sh"]
