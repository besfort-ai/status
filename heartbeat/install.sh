#!/usr/bin/env bash
# Installs the sender of the Relay heartbeat on the machine of the Relay:
#   sudo heartbeat/install.sh <address of your status page> <systemd service of the Relay>
# It asks for the key, or reads it from standard input, and keeps it in a file that only the sender's user can read.
# Running it again replaces the settings and the key, and the timer is off until a run with them worked. DESTDIR puts the files into another folder, for the tests.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

fail() {
  echo "$1" >&2
  exit 1
}

(($# == 2)) || fail 'Usage: sudo heartbeat/install.sh https://status.example.com relay.service'
address="$1" unit="$2"
[[ "$address" =~ ^https://[A-Za-z0-9._~:/-]+$ ]] || fail 'The address must start with https:// and have no spaces.'
[[ "$unit" =~ ^[A-Za-z0-9:_.@-]+$ ]] || fail 'That is not the name of a systemd service.'
[[ -n "${DESTDIR:-}" ]] || ((EUID == 0)) || fail 'Run this with sudo.'

# Read, not taken as an argument, so it isn't on a command line or in the history of the shell.
key=''
read -rs -p 'Key (NUMBERS_KEY of the status page, not shown): ' key || true
[[ ! -t 0 ]] || echo
key="${key%$'\r'}"
key="${key#Authorization: Bearer }"
[[ "$key" =~ ^[[:graph:]]+$ ]] || fail 'No key, or one with spaces in it.'

user=status-heartbeat
config="${DESTDIR:-}/etc/status-heartbeat"
units="${DESTDIR:-}/etc/systemd/system"
bin="${DESTDIR:-}/usr/local/bin"

# The timer of an earlier install must not go on with settings that no run has tried yet. A run that is
# still going has the old ones, so it must not count as the first run below.
if [[ -e "$units/status-heartbeat.timer" ]]; then
  systemctl disable --now status-heartbeat.timer ||
    fail "The timer can't be switched off, so the settings and the key were not changed."
  systemctl stop status-heartbeat.service
fi

id -u "$user" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$user"
install -d -m 755 "$config"
# These belong to the system, so their mode stays as it is.
for folder in "$units" "$bin"; do
  [[ -d "$folder" ]] || install -d -m 755 "$folder"
done
install -m 755 "$here/heartbeat.sh" "$bin/status-heartbeat"
install -m 644 "$here/status-heartbeat.service" "$here/status-heartbeat.timer" "$units/"
printf 'STATUS_ADDRESS=%s\nRELAY_UNIT=%s\n' "$address" "$unit" >"$config/env"
chmod 644 "$config/env"

# A new file that only its owner can open, from the start.
rm -f "$config/key.new"
(umask 077 && printf 'Authorization: Bearer %s\n' "$key" >"$config/key.new")
chmod 400 "$config/key.new"
chown "$user" "$config/key.new"
mv -f "$config/key.new" "$config/key"

systemctl daemon-reload
# One run right away shows a wrong address, key or service name.
systemctl start status-heartbeat.service ||
  fail 'The first run failed, so the timer is off. See journalctl -u status-heartbeat.service, then run this again.'
systemctl enable status-heartbeat.timer
systemctl restart status-heartbeat.timer
echo 'Installed. journalctl -u status-heartbeat.service shows each run.'
