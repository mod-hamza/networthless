#!/usr/bin/env bash
# Pull-based continuous deployment: if origin/main moved and CI passed for it, rebuild and restart.
# Run by networthless-cd.timer. By hand: systemctl start networthless-cd
set -euo pipefail

REPO="${REPO:-mod-hamza/networthless}"
cd "${APP_DIR:-/opt/networthless}"
STATE=".git/cd-failed"

# "pass" only when GitHub reports at least one check and every check succeeded.
verdict() {
  python3 -c '
import json, sys
runs = json.load(sys.stdin)["check_runs"]
if not runs or any(r["status"] != "completed" for r in runs):
    print("wait")
else:
    print("pass" if all(r["conclusion"] in ("success", "skipped") for r in runs) else "fail")'
}

if [ "${1:-}" = "selftest" ]; then
  t() { [ "$(echo "{\"check_runs\":[$1]}" | verdict)" = "$2" ] || { echo "selftest failed: $2 $1" >&2; exit 1; }; }
  ok='{"status":"completed","conclusion":"success"}'
  t "" wait
  t "$ok" pass
  t "$ok,{\"status\":\"in_progress\",\"conclusion\":null}" wait
  t "$ok,{\"status\":\"completed\",\"conclusion\":\"failure\"}" fail
  echo "selftest ok"
  exit 0
fi

git fetch -q origin main
new="$(git rev-parse origin/main)"
old="$(git rev-parse HEAD)"
running="$(docker compose ps -q app)"
[ "$new" = "$old" ] && [ -n "$running" ] && exit 0
[ "$new" = "$(cat "$STATE" 2>/dev/null || true)" ] && exit 0

case "$(curl -fsS "https://api.github.com/repos/$REPO/commits/$new/check-runs" | verdict)" in
  wait) exit 0 ;;
  fail) echo "CI failed for $new, not deploying"; echo "$new" > "$STATE"; exit 1 ;;
esac

# Snapshot the database first: a new version may migrate the schema.
if [ -n "$(docker compose ps -q backup)" ]; then
  docker compose exec -T backup bash -c '. /backup/cron.env && /backup/backup.sh now'
fi

git reset -q --hard "$new"
if docker compose up -d --build --wait; then
  rm -f "$STATE"
  docker image prune -f >/dev/null
  echo "deployed $new"
  exit 0
fi

echo "deploy of $new failed, going back to $old" >&2
echo "$new" > "$STATE"
git reset -q --hard "$old"
# shortcut: code rolls back, migrations do not; restore the pre-deploy backup if a schema change broke the old code.
docker compose up -d --build --wait
exit 1
