#!/usr/bin/env bash
# Sends the Relay heartbeat to your status page, but only while the Relay on this machine runs.
# STATUS_ADDRESS is the address of the page, RELAY_UNIT the systemd service of the Relay, and KEY_FILE
# the file with the line "Authorization: Bearer <key>", which only its user may read.
set -euo pipefail
: "${STATUS_ADDRESS:?is not set}" "${RELAY_UNIT:?is not set}" "${KEY_FILE:?is not set}"

fail() {
  echo "$1" >&2
  exit 1
}

# Plain http is only for a server on this machine. The port has to end there, or 127.0.0.1 could be a user name before an @.
[[ "$STATUS_ADDRESS" == https://* || "$STATUS_ADDRESS" =~ ^http://127\.0\.0\.1:[0-9]+(/|$) ]] || fail 'STATUS_ADDRESS must start with https://'

if ! systemctl is-active --quiet -- "$RELAY_UNIT"; then
  # A mistyped name must not look like a Relay that is stopped.
  load="$(systemctl show --property=LoadState --value -- "$RELAY_UNIT")" || fail "systemd gave no answer about $RELAY_UNIT."
  [[ "$load" == loaded || "$load" == masked ]] || fail "systemd can't load $RELAY_UNIT: ${load:-no such unit}"
  echo "$RELAY_UNIT is not running, so no heartbeat is sent."
  exit 0
fi

mode="$(stat -L -c %a -- "$KEY_FILE")" || fail 'The key file is missing.'
[[ "$mode" == *00 ]] || fail "The key file has mode $mode. Let only its user read it: chmod 400"

# curl reads the key from the file, so it isn't on the command line.
code="$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' \
  --header "@$KEY_FILE" --request POST "${STATUS_ADDRESS%/}/heartbeat")" || fail 'The status page did not answer.'
[[ "$code" == 204 ]] || fail "The status page did not take the heartbeat: HTTP $code"
