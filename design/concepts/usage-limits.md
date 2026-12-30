# Concept: Usage limits

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Show how much of the plan's usage limits has been used, so you can see from the board that you are about to be cut off, and when the limit resets, without running `/usage` in a session. Claude Code meters a subscription in a five-hour window and a seven-day window, and stops every session when either is used up.

## Boundaries

**Owns:**

- `statusline.ts`, a status-line command for Claude Code that saves the `rate_limits` part of its input to the usage snapshot, and prints nothing.
- The usage snapshot file, `~/Library/Caches/session-board/usage.json`: its format, when it is rewritten, and writing it atomically.
- `~/Library/Caches/session-board/seen.json`, the status each session had at its last status-line run.
- Each session's running cost, `~/Library/Caches/session-board/cost/<session id>.json`, saved from the status-line input's `cost.total_cost_usd` for the cards ([Transcript digest](transcript-digest.md) criterion 3a).
- Reading the snapshot for the server and reducing it to the `usage` field of `/api/sessions`.
- Registering the status-line command in `~/.claude/settings.json` on install, and removing it on uninstall, only when it is this project's command.

**Does not own:**

- The numbers. They are the Anthropic API's, passed on by Claude Code. This concept never calls the API and never reads credentials.
- When the status line runs, which is Claude Code's choice (see the decisions below).
- Drawing the meter, owned by [Dashboard UI](dashboard-ui.md).
- Serving the field, owned by [HTTP API](http-api.md).
- Running `install.sh`, owned by [Service supervision](service-supervision.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| Claude Code (external) | Runs `statusline.ts` with its status-line JSON on stdin, which carries `rate_limits`, on its own redraws and every 60 s | `implemented` |
| Session registry (external) | `statusline.ts` reads the running session's `status` from `~/.claude/sessions/<pid>.json`, matched by `session_id` | `implemented` |
| [HTTP API](http-api.md) | Reads the snapshot on each `/api/sessions` request and adds `usage` | `implemented` |
| [Service supervision](service-supervision.md) | `install.sh` registers the status-line command, and `--uninstall` removes it | `implemented` |

## Design decisions

- **The status line is the only local source.** The five-hour and seven-day percentages are not written to any file under `~/.claude`. Claude Code reads them from the API's response headers and hands them only to a status-line command, as `rate_limits.five_hour` and `rate_limits.seven_day` (present in 2.1.337; `rate_limits_available` is false, and `rate_limits` null, for API keys, Bedrock and Vertex). Calling the API's usage endpoint ourselves would mean reading the OAuth token from the keychain, which this project does not do.
- **No request to Anthropic is added.** In 2.1.337 the status line's `rate_limits` is filled from what Claude Code keeps in memory from the rate-limit headers of its normal model requests. The status line does not call `/api/oauth/usage`; the only fetch near it is for usage-credit spend under a gateway sign-in, which this setup does not use. `statusline.ts` makes no network request at all.
- **Rewritten on a cadence, not on every redraw.** Claude Code redraws the status line many times a turn. The snapshot is rewritten only when: there is none yet; a figure has become newer (see the next decision) and either window is at 90 % or more, because near the limit every change matters, or the running session's registry status has gone from `busy` to `idle`, `waiting` or `shell` since its previous run, because a finished turn is when usage has just moved and when you look at the board, or the snapshot is 5 minutes old or older; or the snapshot is 5 minutes old and the running session is working or has just finished, which refreshes its age. Every other run reads stdin, decides, and exits without writing.
- **A 60-second `refreshInterval`.** Claude Code may not redraw the status line after the registry turns idle, so without a timer a finished turn could go unseen until the next one. With `refreshInterval: 60`, an idle session reruns the command once a minute. Each rerun is local: it reads memory Claude Code already holds and makes no request.
- **The command prints nothing.** You have no status line today. An empty one keeps the terminal looking as it does now.
- **It does not take over someone else's status line.** If `statusLine` is already set to another command, `install.sh` leaves it, and says that the meter needs `statusline.ts` to be called from that command, with the same stdin. Because the command prints nothing, it can sit in front of another status line (`tee >(bun statusline.ts) | other-command`) without changing what that line shows.
- **One snapshot, merged per window, the newer report wins.** Every session runs the status line, but each passes on the figures from its own last model request. An idle session's figures can be hours or days old, and one that has not made a request since a window ended may leave that window out. Arrival order therefore says nothing about age (on 07-12-2026, idle sessions' 60-second reruns replaced 42 % and 51 % with a seven-day 7 % and no five-hour window). The transcript's modification time is no guide either, because records are written without a request. What dates a report is the reporting session's last request: its running cost rising says it made one, and that time is saved with its cost. So a later `resets_at` is a later window and always wins; within one window, the report from the session whose last request is latest wins, whether its figure is higher or lower. Each saved window keeps that request time. A report from a session with no known request time (seen for the first time, or not since its cost was first saved) is believed only over a saved window with no request time either, and only when higher. A window missing from the input keeps its saved value. All sessions on this machine share one account, so the reports are of the same windows.
- **Why not "within a window the percentage only rises".** That was the rule until 30-12-2026, with an exception for a fall to under half from a session that had made a request since. Anthropic can lower usage without moving the reset time, and not always to under half: on 30-12-2026 the board showed a seven-day 99 % while `/usage` and Claude Code's own cached figure said 54 %. Logging the status-line input for 100 seconds showed every live session reporting the same window with figures of 41, 46, 53, 57, 90 and 99 %. The sessions then working reported 53 %; the 99 % came from a session idle since 28-12-2026, the highest and so the winner. Judging by the request time makes any fall count, from any session that has made a request since the saved figure's.
- **Only a working session refreshes the snapshot's age.** An idle session's report that changes nothing says nothing about now, so it never rewrites the snapshot. The age the board shows is the time a working or just-finished session last confirmed the figures, or a figure last became newer.
- **The snapshot lives in `~/Library/Caches`, not the repository.** It changes many times a minute. Keeping it out of the repository keeps it out of git and away from the watchdog's watched paths.
- **Written atomically**, to a temporary file in the same folder and then renamed, so the server never reads half a file.
- **Only the two plan windows, read defensively.** The snapshot keeps `five_hour` and `seven_day` as given. The server reads a percentage from `used_percentage`, or `utilization` when that is missing, and the reset time from `resets_at` as Unix seconds or an ISO 8601 string. Both spellings appear in the 2.1.337 binary, and this is internal data (see the design index). A window whose percentage is missing or not a number is left out.
- **The data is only as fresh as the last status-line redraw.** Claude Code redraws it when a session's conversation changes, so with no session running the snapshot ages. The board shows the snapshot's age, and treats a window whose reset time has passed as reset rather than showing its old percentage.
- **Colour follows thresholds the board sets.** Below 75 % is normal, 75 % or more is a warning, and 90 % or more is critical. Claude Code warns at similar points. The thresholds are the board's own, because the status-line input carries no severity.

## Acceptance criteria

1. Given status-line JSON on stdin with `rate_limits` holding `five_hour` or `seven_day`, and one of the conditions in criterion 1a, then `statusline.ts` writes `{"capturedAt": <Unix ms>, "five_hour": ..., "seven_day": ...}` to the snapshot file and prints nothing. The two windows are copied as given.
1a. The snapshot is rewritten when, and only when: there is no readable snapshot; or the merged windows (criterion 1d) differ from the snapshot and either window's `used_percentage`, merged or saved, is 90 or more (so the drop when a window resets is written at once); or the merged windows differ and the session has just finished a turn, meaning the registry entry whose `sessionId` is the input's `session_id` has `status` `idle`, `waiting` or `shell` and `seen.json` recorded `busy` for it; or the snapshot's `capturedAt` is 5 minutes old or older and either the merged windows differ or the session's registry `status` is `busy` or it has just finished a turn.
1b. Each run records the session's registry status in `seen.json` when it differs from what is recorded there, keeping at most the 50 most recent sessions. A session with no registry entry is not recorded.
1c. `statusline.ts` makes no network request.
1d. Each window is merged. An input window with a later `resets_at` than the saved one replaces it. With the same `resets_at`, it replaces the saved one when the input's session last made a request (its cost was last seen to rise) after the saved window's `requestAt`, or the saved window has none; whether its percentage is higher or lower does not matter. An input window from a session with no known request time replaces a saved one only when the saved one has no `requestAt` and the input's percentage is higher. A window absent from the input, or without a numeric percentage, keeps its saved value. A replaced window is saved with `requestAt`, the input session's last request time, when it has one. A saved window from before this rule that carries `droppedAt` is treated as having that time as its `requestAt`.
1e. Given an input window with the saved one's `resets_at` and a lower percentage that replaces it (criterion 1d), then the snapshot is rewritten at once, whatever 1a says.
1f. "The merged windows differ from the snapshot" in criterion 1a means a window's percentage or `resets_at` differs; a change of `requestAt` alone is written only alongside another change.
2. Given stdin that is not JSON, or JSON whose `rate_limits` is null or absent, then the snapshot is left as it was and the command prints nothing and exits 0.
3. The snapshot is written to a temporary file in the same folder and renamed into place. The folder is created if missing.
4. `statusline.ts` finishes within 200 ms and never writes to stderr on success, so the terminal is not slowed or marked.
5. Given a snapshot, then `/api/sessions` carries `usage: {"capturedAt": <ISO 8601>, "fiveHour"?: {"percent": <0-100>, "resetsAt"?: <ISO 8601>}, "sevenDay"?: {...}}`. `percent` is taken from `used_percentage`, or from `utilization` when `used_percentage` is absent. `resetsAt` is taken from `resets_at`, read as Unix seconds when a number and as ISO 8601 when a string.
6. Given no snapshot file, or one that cannot be read or parsed, or one holding neither window, then `usage` is null.
7. Given `install.sh` and no `statusLine` in `~/.claude/settings.json`, then it sets `statusLine` to `{"type": "command", "command": "<bun path> <repo>/statusline.ts", "refreshInterval": 60}` and keeps every other setting unchanged.
8. Given `install.sh` and a `statusLine` that is already this project's command, then it is rewritten with the current paths. Given any other `statusLine`, then it is left unchanged and `install.sh` prints how to chain `statusline.ts`.
9. Given `install.sh --uninstall`, then `statusLine` is removed only if it is this project's command.
10. Given `~/.claude/settings.json` is not valid JSON, then `install.sh` leaves it unchanged and says so, and still installs the agents.
11. Given status-line JSON with a `session_id` shaped as a UUID and a non-negative number `cost.total_cost_usd`, then `statusline.ts` writes `{"usd": <cost>, "at": <Unix ms>, "requestAt"?: <when the cost was last seen to rise>, "durationMs"?: <cost.total_duration_ms>, "version"?: <version>}` to `cost/<session_id>.json` atomically, only when `usd` differs from the saved one or the saved one lacks `durationMs`, whether or not `rate_limits` is present. Any other `session_id` or cost writes nothing. The files are not removed; each is under 150 bytes.

## Known implementation gaps

- Automated tests cover criteria 1d to 1f only.
- Criteria 1d to 1f as rewritten on 30-12-2026 are covered by `test/usage-reset.test.ts`. The same day, on the live machine, the snapshot went from a stuck 99 % to 53 % within a minute of the change, matching `/usage`, and stayed there through the idle sessions' next refreshes, the session that had reported 99 % among them.
- After a fall, a request that began before it but finishes after it can put the old figure back, until the next request by any session corrects it.
- The other criteria were checked by hand on 07-12-2026 on Claude Code 2.1.337: criteria 1 to 3 and 1a to 1d by feeding `statusline.ts` made-up input with a made-up registry under a throwaway home folder (first write, no write while busy and fresh, write on busy to idle, write on every change at 90 % or more, the drop from 95 % to 3 % written at once, write at 5 minutes old, nothing written or printed for invalid input or null `rate_limits`); and criterion 1d against the reports of three idle sessions captured on 07-12-2026 (a seven-day 4 % and 7 % with the current reset time, and a two-week-old pair from Claude Code 2.1.220), none of which changed a snapshot holding 42 % and 51 %, or refreshed its age. criteria 7 to 10 against a throwaway `settings.json` (absent, ours, someone else's, invalid, missing file).
- The first real snapshot, taken within seconds of installing, held `five_hour` and `seven_day` with `used_percentage` (whole numbers) and `resets_at` (Unix seconds), as criterion 5 expects. `utilization` and ISO 8601 reset times are read too but have not been seen.
- "This project's command" (criteria 8 and 9) is recognised as a command ending in `/statusline.ts`. A status line of someone else's that happens to end that way would be treated as ours.
- Per-model weekly windows (`seven_day_opus`, `seven_day_sonnet`, `model_scoped`) and usage-credit spend are not shown.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
