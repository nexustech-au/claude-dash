#!/bin/bash
# Watchdog for local.session-board. Run by the LaunchAgent local.session-board.watchdog
# every 30 seconds and whenever a file in this directory changes.
# Restarts the service when /healthz does not answer (sooner on a quiet machine
# than on a busy one, and never just after a start), when the code on disk
# or .env differs from what the running process loaded, or when the bun the
# service starts has been upgraded since it started.
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$DIR/.env" ]; then set -a; . "$DIR/.env"; set +a; fi
PORT="${SESSION_BOARD_PORT:-7377}"
LABEL="gui/$(id -u)/local.session-board"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

# Let an editor finish writing before hashing, so one save gives one restart.
sleep 2

disk_hash="$(cat "$DIR/server.ts" "$DIR/names.ts" "$DIR/requests.ts" "$DIR/history.ts" "$DIR/roles.ts" "$DIR/attachments.ts" "$DIR/index.html" "$DIR/.env" 2>/dev/null | shasum -a 256 | cut -d' ' -f1)"
health="$(curl -sf --max-time 5 "http://127.0.0.1:$PORT/healthz")"

if [ -z "$health" ]; then
  # Give a fresh start (launchd restart or reload) time to bind before acting.
  sleep 5
  health="$(curl -sf --max-time 5 "http://127.0.0.1:$PORT/healthz")"
fi

# A server that has just started, or is on an overloaded machine, may only be slow. Restarting
# it then throws away what it has read and adds to the load, so give it time first.
SILENT="${SESSION_BOARD_WATCHDOG_STATE:-$HOME/Library/Caches/session-board/watchdog-silent-since}"
if [ -z "$health" ]; then
  now="$(date +%s)"
  mkdir -p "$(dirname "$SILENT")"
  since="$(cat "$SILENT" 2>/dev/null)"
  case "$since" in ''|*[!0-9]*) since="$now"; echo "$now" > "$SILENT" ;; esac
  pid="$(launchctl print "$LABEL" 2>/dev/null | awk '$1 == "pid" { print $3; exit }')"
  age=""
  [ -n "$pid" ] && age="$(ps -o etime= -p "$pid" | awk -F'[-:]' '{ s = 0; n = NF; m[1] = 1; m[2] = 60; m[3] = 3600; m[4] = 86400; for (i = 0; i < n; i++) s += $(n - i) * m[i + 1]; print s }')"
  load="$(sysctl -n vm.loadavg | awk '{ print $2 }')"
  cores="$(sysctl -n hw.ncpu)"
  if awk -v l="$load" -v c="$cores" 'BEGIN { exit !(l > c) }'; then grace=300; quiet=300; else grace=60; quiet=0; fi
  silent=$((now - since))
  if [ -n "$age" ] && { [ "$age" -lt "$grace" ] || [ "$silent" -lt "$quiet" ]; }; then
    log "healthz not answering, waiting (up ${age}s, silent ${silent}s, load $load on $cores cores)"
    exit 0
  fi
  log "healthz not answering, restarting (up ${age:-?}s, silent ${silent}s, load $load on $cores cores)"
  rm -f "$SILENT"
  launchctl kickstart -k "$LABEL"
  exit 0
fi
rm -f "$SILENT"

field() { printf '%s' "$health" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1],""))' "$1"; }
running_hash="$(field codeHash)"
if [ "$running_hash" != "$disk_hash" ]; then
  log "code changed (${running_hash:0:12} -> ${disk_hash:0:12}), restarting"
  launchctl kickstart -k "$LABEL"
  exit 0
fi

# A Homebrew upgrade replaces bun and deletes the old one, which the server keeps running.
# macOS then refuses the old process control of Terminal, so restart it on the new bun.
running_bun="$(field runtime)"
agent_bun="$(/usr/bin/plutil -extract ProgramArguments.0 raw "$HOME/Library/LaunchAgents/local.session-board.plist" 2>/dev/null)"
if [ -n "$running_bun" ] && [ -n "$agent_bun" ]; then
  new_bun="$(/usr/bin/python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$agent_bun")"
  if [ -x "$new_bun" ] && [ "$new_bun" != "$running_bun" ]; then
    log "bun changed ($running_bun -> $new_bun), restarting"
    launchctl kickstart -k "$LABEL"
  fi
fi
