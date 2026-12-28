#!/usr/bin/env bash
# Checks that the live address serves the status page and this version's stylesheet. Tries for two
# minutes, because a new version takes a moment to reach every location.
set -euo pipefail
cd "$(dirname "$0")/.."
address="${1:-$(sed -n "s/^export const address = '\(.*\)';/\1/p" src/config.ts)}"

for _ in $(seq 12); do
  html="$(curl -fsS "$address/" || true)"
  if [[ "$html" == *" status</title>"* ]] &&
    curl -fsS "$address/style.css" | cmp -s - public/style.css; then
    echo "$address serves the status page."
    exit 0
  fi
  sleep 10
done
echo "$address does not serve this version" >&2
exit 1
