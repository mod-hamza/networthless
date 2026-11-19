# Backups and restore

Net Worthless ships a `backup` service next to `db` and `app`. It runs `pg_dump` on a schedule, encrypts the dump and the attachments folder with [age](https://age-encryption.org), writes a SHA-256 checksum for each file, and deletes old backups according to a retention rule. Every run, success or failure, writes one row to the `backup_run` table. The Settings page reads that table.

## What you get

For each run, in the `backups` volume:

- `networthless-<YYYYMMDD-HHMMSS>.dump.age`: the database, `pg_dump` custom format, encrypted.
- `networthless-attachments-<YYYYMMDD-HHMMSS>.tar.gz.age`: the attachments folder, if it is mounted. Encrypted.
- A `.sha256` file next to each of the above.

Retention keeps:

- the newest backup of each of the last 7 days,
- the newest backup of each of the last 4 Sundays that have one,
- the newest backup of each of the last 6 months that have one (the 1st of the month).

Filenames carry the date, so retention needs no extra state.

## 1. Create an age key pair

Do this on your own computer, not on the server.

```sh
# Install age first (https://github.com/FiloSottile/age/releases, or your package manager).
age-keygen -o networthless-backup-key.txt
```

The command prints a public key that starts with `age1...`. The file `networthless-backup-key.txt` holds the private key. Both lines are needed for restore.

Store the private key file somewhere safe and separate from the server, for example a password manager or an encrypted USB drive. Without it, the backups cannot be decrypted. Do not commit it to git. Keep it off the server except during a restore, when you mount it for one command (see section 5).

To encrypt for two people, give the public keys comma-separated. Either key can then decrypt.

## 2. Configure the server

On the server, in the project's `.env`:

```sh
BACKUP_AGE_RECIPIENT=age1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
BACKUP_CRON="0 3 * * *"   # optional, 5-field cron in UTC, default daily 03:00
```

`BACKUP_AGE_RECIPIENT` is required. The backup container refuses to start without it, and the log says why. This is deliberate: a backup you cannot decrypt is worse than no backup.

Start or rebuild the stack:

```sh
docker compose up -d --build
docker compose logs backup
```

The log should show `scheduled '0 3 * * *' (UTC)`.

## 3. Run a backup now

```sh
docker compose exec backup /backup/backup.sh now
```

Then check the files and the log:

```sh
docker compose exec backup ls -l /backups
docker compose exec db psql -U networthless -d networthless -c "select status, size_bytes, error, started_at, finished_at from backup_run order by started_at desc limit 5;"
```

A successful run shows `status = succeeded` and a size. A failed run shows `status = failed` and a short error.

## 4. Copy backups off the server

The volume lives on this server. A disk failure takes the database and the backups together. Copy the `backups` volume off the server regularly. Example:

```sh
docker compose cp backup:/backups ./offserver-backups
```

Copies are safe to store anywhere, because the files are encrypted. You still need the private key to use them.

## 5. Restore into a fresh stack

Use this when the database is lost, or to check that a backup works. The restore overwrites the database named in `DATABASE_URL`. Run it only on the new stack.

Steps:

1. On the new server, clone the repository and create `.env` with the same `POSTGRES_PASSWORD`, `MASTER_KEY`, and `BACKUP_AGE_RECIPIENT`. `MASTER_KEY` must match the old server, or encrypted fields cannot be read.

2. Create the containers without starting them. This creates the `backups` and `attachments` volumes:

   ```sh
   docker compose create backup
   ```

3. Copy the backup files into the `backups` volume. Use the stamp of the backup you want. Attachments are optional.

   ```sh
   docker compose cp ./offserver-backups/networthless-20261102-030000.dump.age backup:/backups/
   docker compose cp ./offserver-backups/networthless-20261102-030000.dump.age.sha256 backup:/backups/
   docker compose cp ./offserver-backups/networthless-attachments-20261102-030000.tar.gz.age backup:/backups/
   docker compose cp ./offserver-backups/networthless-attachments-20261102-030000.tar.gz.age.sha256 backup:/backups/
   ```

4. Run the restore in a one-off container. The private key is mounted read-only from your current folder, so it never sits on the server's disk inside the volume:

   ```sh
   docker compose run --rm \
     -e RESTORE_CONFIRM=yes \
     -v "$PWD/networthless-backup-key.txt:/restore-key.txt:ro" \
     --entrypoint /backup/restore.sh \
     backup /backups/networthless-20261102-030000.dump.age /restore-key.txt
   ```

   The script checks the SHA-256 first and stops on a mismatch. It then decrypts the dump straight into `pg_restore`, and extracts the attachments archive into `/data` if one exists for that stamp. The `db` service starts automatically because `backup` depends on it.

6. Start the app:

   ```sh
   docker compose up -d --build
   ```

   The app runs migrations on start. On a restored schema these do nothing.

7. Check the result. Sign in, check the account balances and the latest transactions. Check that an attachment opens if you have any.

If the restore fails partway, the database may be in a mixed state. Start again from step 4 with the same file. `--clean --if-exists` drops and recreates objects.

## Verify restores regularly

A backup you have never restored is a guess. Restore one backup into a spare stack every few months, and check the balances.

## Troubleshooting

- `BACKUP_AGE_RECIPIENT is not set`: the key is missing from `.env`. Add it and run `docker compose up -d backup`.
- `checksum mismatch`: the file changed or copied badly. Copy it again from the source.
- `pg_dump or encryption failed`: check `docker compose logs backup`. Usually the database is down or the recipient key is not a valid `age1...` key.
- `restore: this overwrites the database`: you forgot `RESTORE_CONFIRM=yes`. This is on purpose.
- Attachments are not in the backup: the `attachments` volume is not mounted in the `app` service. See the note below.

## Note on attachments

The `backup` service mounts the `attachments` volume at `/data/attachments`. For attachments to be backed up, the `app` service must mount the same volume at the same path. Add this to the `app` service in `docker-compose.yml` when attachments are in use:

```yaml
    volumes:
      - attachments:/data/attachments
```

Until then the backup runs fine and skips the attachments archive, and the log says so.

## Settings page and failures

`backup_run` holds the status of every run. The Settings page reads the newest row and the newest successful one. A failed run should also raise a `backup failed` notification. Check the log if no notification arrives.
