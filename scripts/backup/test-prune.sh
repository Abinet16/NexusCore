#!/bin/sh
# Self-test of prune.sh retention (no Docker, no Postgres): `sh scripts/backup/test-prune.sh`
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d); trap 'rm -rf "$root"' EXIT

# 3 backups/day (01:00, 13:00, 23:00 UTC) for 400 days ending 2026-12-22, plus a foreign directory that must survive.
awk 'BEGIN {
  for (i = 0; i < 400; i++) {
    t = mktime("2026 12 22 12 00 00") - i * 86400
    d = strftime("%Y%m%d", t, 1)
    printf "%sT010000Z\n%sT130000Z\n%sT230000Z\n", d, d, d
  }
}' > "$root/.names" 2>/dev/null || true
if [ ! -s "$root/.names" ]; then
  # awk without mktime (busybox/macOS): generate with date
  i=0; : > "$root/.names"
  while [ "$i" -lt 400 ]; do
    d=$(date -u -d "2026-12-22 -$i days" +%Y%m%d 2>/dev/null || date -u -v-"${i}"d -j -f %Y%m%d 20261222 +%Y%m%d)
    printf '%sT010000Z\n%sT130000Z\n%sT230000Z\n' "$d" "$d" "$d" >> "$root/.names"
    i=$((i + 1))
  done
fi
while IFS= read -r n; do mkdir "$root/$n"; done < "$root/.names"
mkdir "$root/keep-me-not-a-backup"

NEXUS_PRUNE_DRY_RUN=0 "$here/prune.sh" "$root" 7 4 12 > /dev/null
left=$(ls -1 "$root" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | wc -l | tr -d ' ')
newest=$(ls -1 "$root" | grep -E '^[0-9]{8}T' | sort -r | head -n 1)
days=$(ls -1 "$root" | grep -E '^[0-9]{8}T' | cut -c1-8 | sort -u | wc -l | tr -d ' ')
[ -d "$root/keep-me-not-a-backup" ] || { echo "FAIL: foreign directory deleted"; exit 1; }
[ "$newest" = 20261222T230000Z ] || { echo "FAIL: newest backup of the newest day not kept ($newest)"; exit 1; }
[ ! -d "$root/20261222T130000Z" ] || { echo "FAIL: older backup of the same day kept"; exit 1; }
# 7 daily + <=4 weekly (3-4 beyond the 7 days) + <=12 monthly (11-12 beyond) => 21..23 backups, one per day
[ "$left" -ge 19 ] && [ "$left" -le 23 ] && [ "$left" = "$days" ] || { echo "FAIL: unexpected retention: $left backups on $days days"; exit 1; }
echo "ok: $left backups kept (7 daily + weekly + monthly), newest $newest"
