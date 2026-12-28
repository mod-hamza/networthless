# Continuous deployment

The server pulls; GitHub holds no keys to it. Every two minutes `cd.sh` checks `main`. When it moved and every CI check passed, it backs up the database, rebuilds, and restarts. If the new version does not become healthy it returns to the previous one and does not retry that commit.

## Set up a server

```sh
sudo git clone https://github.com/mod-hamza/networthless.git /opt/networthless
cd /opt/networthless
sudo cp .env.example .env   # fill in, see the root README
sudo cp deploy/networthless-cd.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now networthless-cd.timer
```

Put server-specific settings (proxy network, ports) in `docker-compose.override.yml`; git ignores it.

## Watch it

```sh
journalctl -u networthless-cd -n 100
```

Before each update the script takes an encrypted backup. Restoring one is covered in [BACKUP](../docs/BACKUP.md).
