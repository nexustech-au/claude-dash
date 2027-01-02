# Concept: Watchdog

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Catch the three failures launchd cannot see on its own: a server that is running but not answering, a server still running old code after the code or settings changed, and a server still running a `bun` that has since been upgraded and deleted.

## Boundaries

**Owns:**

- `~/Library/Caches/session-board/watchdog-silent-since`: when the server was first found not answering, removed once it answers or is restarted.
- `watchdog.sh`: the health check, the code-hash comparison, the runtime comparison and the restart.

**Does not own:**

- Restarting a server that exited, which launchd does under [Service supervision](service-supervision.md).
- When the watchdog runs, which its LaunchAgent sets.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Reads `/healthz` with a 5-second timeout | `implemented` |
| macOS launchd (external) | Runs it every 30 seconds and when `server.ts`, `names.ts`, `requests.ts`, `history.ts`, `roles.ts`, `attachments.ts`, `index.html` or `.env` changes; it calls `launchctl kickstart -k` | `implemented` |
| [Configuration](configuration.md) | Sources `.env` for the port; hashes `.env` | `implemented` |
| [Service supervision](service-supervision.md) | Reads the `bun` path from the server's installed plist (`ProgramArguments`) | `implemented` |

## Design decisions

- **Reload by comparing hashes, not with `bun --watch`.** `bun --watch` only follows imported modules, so it misses `index.html` and `.env`. Comparing the running process's hash with the files on disk covers all three and is visible in `/healthz`.
- **Restart when `bun` is upgraded.** Homebrew's `bun` is signed ad hoc, so macOS's Automation permission to control Terminal belongs to that exact binary. An upgrade deletes the old binary while the server keeps running it, and macOS then refuses the running process control of Terminal (seen on 14-12-2026: replies and answers failed with the Automation error). Restarting on the new binary was enough; no new permission was needed.
- **Wait before acting.** A 2-second pause lets an editor finish saving, so one save gives one restart. A further 5-second retry before declaring the server dead avoids restarting one that is still starting.
- **Patience depends on age and load.** A server that has just started, or that is on an overloaded machine, may be slow and not stuck. Restarting it discards the transcripts it has read and adds work to a busy machine, and that can repeat with the board unavailable throughout (seen 22-12-2026). So a server gets a minute after starting, and when the one-minute load average is above the number of cores it gets five minutes after starting and five minutes of silence. A server that is really stuck is still restarted, only later. The load is read by the watchdog itself, because a server that does not answer cannot report it.

## Acceptance criteria

1. Given `/healthz` answers and its `codeHash` matches the SHA-256 of `server.ts`, `names.ts`, `requests.ts`, `history.ts`, `roles.ts`, `attachments.ts`, `index.html` and `.env` on disk (concatenated in that order), then the watchdog does nothing.
2. Given the hashes differ, then the watchdog logs the old and new hash prefixes and restarts the server.
3. Given `/healthz` does not answer within 5 seconds on two attempts 5 seconds apart, and the server's process has been up for at least 60 seconds, then the watchdog logs it and restarts the server. Given it has been up for less, then the watchdog logs that it is waiting and does nothing else.
3a. Given the one-minute load average is above the number of cores, then the server is restarted for not answering only when it has been up for at least 5 minutes and has not answered on any run for at least 5 minutes.
3b. Given the server has no running process, then it is restarted at once, whatever the load.
3c. Given `/healthz` answers, then the time it was first found silent is forgotten.
4. Given `.env` sets `SESSION_BOARD_PORT`, then the watchdog checks that port.
5. Given a saved change to `server.ts`, `names.ts`, `requests.ts`, `history.ts`, `roles.ts`, `attachments.ts`, `index.html` or `.env`, then the server is running the new code within about 10 seconds.
6. Given the code is unchanged and the real path of the `bun` named in the server's plist is an executable file that differs from `/healthz`'s `runtime`, then the watchdog logs both paths and restarts the server, so after a `bun` upgrade the server runs the new `bun` within about 30 seconds. Given either path cannot be read, it does nothing.

## Known implementation gaps

- Automated tests cover criteria 3 to 3c only, with stand-ins for the system commands. Criteria 2, 3 and 5 were checked by hand on 16-11-2026 (edit to `index.html`; server paused with `SIGSTOP`). Criterion 6 was checked by hand on 14-12-2026 by running the watchdog against a server started from a copy of `bun` at another path.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
