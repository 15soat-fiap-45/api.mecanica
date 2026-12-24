#!/usr/bin/env bash
# Runs against an API that is already up. Needs k6 installed.
# Usage: ADMIN_PASSWORD=... ./loadtest/run.sh [users...]
# Optional env: BASE_URL (http://localhost:3000), ADMIN_EMAIL, THINK_TIME (10), RAMP (1m), HOLD (3m)
set -euo pipefail
cd "$(dirname "$0")"

: "${ADMIN_PASSWORD:?Set ADMIN_PASSWORD (a manager account)}"
command -v k6 >/dev/null || { echo 'k6 is not installed' >&2; exit 1; }

levels=("$@")
[ ${#levels[@]} -gt 0 ] || levels=(100 1000 10000 100000)
mkdir -p results

status=0
for users in "${levels[@]}"; do
    echo "=== ${users} users ==="
    python3 monitor.py "results/${users}-resources.csv" &
    monitor=$!
    USERS="$users" k6 run --summary-export "results/${users}.json" \
        --log-output="file=results/${users}-k6.log" load-test.js || status=$?
    kill "$monitor"
    # A failed setup sends no load, and its thresholds would look green.
    if ! grep -q LOAD_START "results/${users}-k6.log"; then
        echo "setup failed for ${users} users, see results/${users}-k6.log" >&2
        status=1
    fi
    sleep "${COOLDOWN:-20}"
done
exit "$status"
