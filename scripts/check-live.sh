#!/usr/bin/env bash
# Checks that the live address serves the status page and this version's stylesheet. With VERSION_ID
# set, the version that answers must be that one too: the Worker names it only to who sends the whole
# id. Tries for two minutes, because a new version takes a moment to reach every location.
set -euo pipefail
cd "$(dirname "$0")/.."
address="${1:-$(sed -n "s/^export const address = '\(.*\)';/\1/p" src/config.ts)}"
# Without the version binding the page cannot say which version it is.
want=''
if grep -q '^[[:space:]]*"version_metadata"' wrangler.jsonc; then want="${VERSION_ID:-}"; fi
ask=()
if [[ -n "$want" ]]; then ask=(-H "x-version: $want"); fi
want="${want:0:8}"

# The title of the status page. The page for when the results can't be read comes with an error, so curl drops it.
title='<title>[^<]* status: [^<]*</title>'

for _ in $(seq 12); do
  html="$(curl -fsS -i ${ask[@]+"${ask[@]}"} "$address/" || true)"
  if [[ "$html" =~ $title ]] &&
    [[ -z "$want" || "${html,,}" == *$'\nx-version: '"$want"$'\r'* ]] &&
    curl -fsS "$address/style.css" | cmp -s - public/style.css; then
    echo "$address serves the status page."
    exit 0
  fi
  sleep 10
done
echo "$address does not serve this version" >&2
exit 1
