#!/bin/bash
# Installs (or reinstalls) the session board as two per-user LaunchAgents,
# built from the templates in launchd/:
#   local.session-board           the server, restarted by launchd whenever it exits
#   local.session-board.watchdog  health and code-change checks (watchdog.sh)
# It also registers statusline.ts as Claude Code's status line, when no other one is set,
# so the board can show the plan's usage limits (design/concepts/usage-limits.md), and registers
# dialog-hook.ts for Claude Code's PermissionRequest and Elicitation hooks, so permission prompts
# and MCP servers' input requests can be answered from the board (design/concepts/permission-answering.md).
# It asks once whether to turn on Remote Control for every Claude Code session, defaulting to no
# (design/concepts/service-supervision.md).
# Uninstall: ./install.sh --uninstall
# Remote Control without asking: ./install.sh --remote-control, or --no-remote-control
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/session-board"
DOMAIN="gui/$(id -u)"
LABELS=(local.session-board local.session-board.watchdog)

BUN="$(command -v bun || true)"

# Adds (install) or removes (uninstall) the statusLine entry in ~/.claude/settings.json,
# touching it only when it is absent or is this project's own command.
status_line() {
  [ -n "$BUN" ] || { echo "bun not found; status line not changed"; return 0; }
  "$BUN" -e '
    const [mode, bun, script] = process.argv.slice(1);
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const file = path.join(os.homedir(), ".claude", "settings.json");
    let settings = {};
    if (fs.existsSync(file)) {
      try { settings = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { console.log(`${file} is not valid JSON; status line not changed`); process.exit(0); }
    }
    const current = settings.statusLine;
    const ours = !current || /\/statusline\.ts"?\s*$/.test(String(current.command ?? ""));
    const q = (s) => JSON.stringify(s);
    if (!ours) {
      if (mode === "install") console.log(`statusLine is already set, so it was left as it is. For the usage meter, have that command also pass its stdin to: ${q(bun)} ${q(script)} (it prints nothing), e.g. tee >(${q(bun)} ${q(script)}) | <your command>`);
      process.exit(0);
    }
    if (mode === "install") settings.statusLine = { type: "command", command: `${q(bun)} ${q(script)}`, refreshInterval: 60 };
    else if (current) delete settings.statusLine;
    else process.exit(0);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n");
    fs.renameSync(tmp, file);
    console.log(mode === "install" ? "status line registered for the usage meter" : "status line removed");
  ' "$1" "$BUN" "$DIR/statusline.ts"
}

# Adds (install) or removes (uninstall) this project's hook entries in ~/.claude/settings.json,
# keeping every other hook and setting.
dialog_hooks() {
  [ -n "$BUN" ] || { echo "bun not found; hooks not changed"; return 0; }
  "$BUN" -e '
    const [mode, bun, script, lib] = process.argv.slice(1);
    const { applyHooks } = await import(lib);
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const file = path.join(os.homedir(), ".claude", "settings.json");
    let settings = {};
    if (fs.existsSync(file)) {
      try { settings = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { console.log(`${file} is not valid JSON; hooks not changed`); process.exit(0); }
    }
    const before = JSON.stringify(settings);
    applyHooks(settings, mode, bun, script);
    if (JSON.stringify(settings) === before) process.exit(0);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n");
    fs.renameSync(tmp, file);
    console.log(mode === "install"
      ? "permission and input hooks registered; sessions started from now on can be answered from the board"
      : "permission and input hooks removed");
  ' "$1" "$BUN" "$DIR/dialog-hook.ts" "$DIR/requests.ts"
}

# Reads (get) or sets (true/false) remoteControlAtStartup in ~/.claude/settings.json, keeping
# every other setting. get prints true, false, invalid, or nothing when it is not set.
remote_control() {
  "$BUN" -e '
    const [mode] = process.argv.slice(1);
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const file = path.join(os.homedir(), ".claude", "settings.json");
    let settings = {};
    if (fs.existsSync(file)) {
      try { settings = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { console.log(mode === "get" ? "invalid" : `${file} is not valid JSON; Remote Control setting not changed`); process.exit(0); }
    }
    const current = settings.remoteControlAtStartup;
    if (mode === "get") { if (typeof current === "boolean") console.log(String(current)); process.exit(0); }
    const want = mode === "true";
    if (current !== want) {
      settings.remoteControlAtStartup = want;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n");
      fs.renameSync(tmp, file);
    }
    console.log(want ? "Remote Control is on for Claude Code sessions started from now on" : "Remote Control is off for new Claude Code sessions");
  ' "$1"
}

# Asks whether to turn Remote Control on, unless a choice was made before or given as a flag.
choose_remote_control() {
  case "$RC" in
    yes) remote_control true; return ;;
    no) remote_control false; return ;;
  esac
  local now; now="$(remote_control get)"
  case "$now" in
    invalid) echo "$HOME/.claude/settings.json is not valid JSON; Remote Control setting not changed"; return ;;
    true) echo "Remote Control is on for every session (./install.sh --no-remote-control turns it off)"; return ;;
    false) echo "Remote Control is off (./install.sh --remote-control turns it on for every session)"; return ;;
  esac
  [ -t 0 ] || return 0
  echo
  echo "Remote Control lets the Claude app on your phone follow and answer every session, and"
  echo "notify you when one is waiting. Sessions then go through claude.ai."
  local answer=""
  read -r -p "Turn on Remote Control for every Claude Code session? [y/N] " answer || true
  case "$(printf '%s' "$answer" | tr '[:upper:]' '[:lower:]')" in
    y|yes) remote_control true ;;
    *) remote_control false ;;
  esac
}

RC=""
case "${1:-}" in
  --remote-control) RC=yes ;;
  --no-remote-control) RC=no ;;
esac

for label in "${LABELS[@]}"; do
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  rm -f "$AGENTS/$label.plist"
done
if [ "${1:-}" = "--uninstall" ]; then status_line uninstall; dialog_hooks uninstall; echo "uninstalled"; exit 0; fi

if [ -z "$BUN" ]; then echo "bun not found on PATH (https://bun.sh)" >&2; exit 1; fi
if [ ! -f "$DIR/.env" ]; then
  cp "$DIR/.env.example" "$DIR/.env"
  echo "created .env from .env.example; edit it to set your ticket prefixes"
fi

mkdir -p "$AGENTS" "$LOGS"
chmod +x "$DIR/watchdog.sh"

# Paths are escaped for sed and for XML before substitution.
esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/[|\\&]/\\&/g'; }
for label in "${LABELS[@]}"; do
  sed -e "s|{{BUN}}|$(esc "$BUN")|g" -e "s|{{DIR}}|$(esc "$DIR")|g" -e "s|{{LOGS}}|$(esc "$LOGS")|g" \
    "$DIR/launchd/$label.plist.template" > "$AGENTS/$label.plist"
  plutil -lint -s "$AGENTS/$label.plist"
  launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"
done

status_line install
dialog_hooks install
choose_remote_control

PORT="$(sed -n 's/^SESSION_BOARD_PORT=//p' "$DIR/.env" | tail -1)"
echo "installed: http://127.0.0.1:${PORT:-7377}  logs: $LOGS"
