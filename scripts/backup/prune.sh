#!/bin/sh
# Retention (docs/OPERATIONS.md §3): keep the newest backup of each of the last <daily> days, <weekly> ISO weeks
# (Monday-based) and <monthly> months; delete the rest. Directory names are the UTC timestamps made by backup.sh.
#   prune.sh <backup-root> [daily=7] [weekly=4] [monthly=12]      NEXUS_PRUNE_DRY_RUN=1 only prints
# Pure sh + awk (no GNU date): safe in the busybox-based backup container and on macOS.
set -eu
root=${1:?usage: prune.sh <backup-root> [daily weekly monthly]}
daily=${2:-7}
weekly=${3:-4}
monthly=${4:-12}
[ -d "$root" ] || { echo "no such directory: $root" >&2; exit 1; }

# Newest first; only directories named like 20261222T030000Z are considered (anything else is never touched).
list=$(ls -1 "$root" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r || true)
[ -n "$list" ] || exit 0

keep=$(printf '%s\n' "$list" | awk -v D="$daily" -v W="$weekly" -v M="$monthly" '
  # days since 1970-01-01 (civil-from-days inverse, Howard Hinnant)
  function days(y, m, d,   era, yoe, doy, doe) {
    if (m <= 2) y -= 1
    era = int(y / 400); yoe = y - era * 400
    doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
    doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
    return era * 146097 + doe - 719468
  }
  {
    y = substr($0, 1, 4) + 0; m = substr($0, 5, 2) + 0; d = substr($0, 7, 2) + 0
    dk = substr($0, 1, 8)
    wk = int((days(y, m, d) + 3) / 7)          # 1970-01-01 was a Thursday -> Monday-based week index
    mk = substr($0, 1, 6)
    keepit = 0
    if (!(dk in sd) && nd < D) { sd[dk] = 1; nd++; keepit = 1 }   # newest backup of each of the last D days
    if (!(wk in sw) && nw < W) { sw[wk] = 1; nw++; keepit = 1 }   # ... of each of the last W weeks
    if (!(mk in sm) && nm < M) { sm[mk] = 1; nm++; keepit = 1 }   # ... of each of the last M months
    if (keepit) print
  }')

for name in $list; do
  if printf '%s\n' "$keep" | grep -qx "$name"; then continue; fi
  if [ "${NEXUS_PRUNE_DRY_RUN:-0}" = 1 ]; then echo "would delete $root/$name"; else rm -rf "${root:?}/$name"; echo "deleted $root/$name"; fi
done
