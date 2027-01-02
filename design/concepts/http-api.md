# Concept: HTTP API

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Serve the dashboard and its data to a browser on the same machine, accept prompts to send to a waiting session, and report the server's health to the watchdog.

## Boundaries

**Owns:**

- The routes `/`, `/api/sessions`, `POST /api/sessions/<id>/prompt`, `POST /api/sessions/<id>/close`, `POST /api/sessions/<id>/answer`, `POST /api/sessions/<id>/permission`, `POST /api/sessions/<id>/input`, `POST /api/sessions/new` and `/healthz`, and the listening address.
- Refusing requests that do not come from the dashboard page itself.
- The code hash reported by `/healthz`.

**Does not own:**

- The session data, assembled by [Session discovery](session-discovery.md).
- The usage figures, read by [Usage limits](usage-limits.md).
- Sending a prompt, done by [Prompt delivery](prompt-delivery.md).
- Closing a session, done by [Session closing](session-closing.md).
- Starting a session, done by [Session starting](session-starting.md).
- The page's behaviour, owned by [Dashboard UI](dashboard-ui.md).
- Keeping the process running, owned by [Service supervision](service-supervision.md) and [Watchdog](watchdog.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [Session discovery](session-discovery.md) | Calls it on every `/api/sessions` request | `implemented` |
| [Dashboard UI](dashboard-ui.md) | Serves `index.html` at `/`; answers its polling and its prompt requests | `implemented` |
| [Prompt delivery](prompt-delivery.md) | Passes the session id and text, maps the outcome to a status code | `implemented` |
| [Question answering](question-answering.md) | Adds the on-screen menu to waiting sessions; passes one page's answer, maps the outcome to a status code | `implemented` |
| [Permission answering](permission-answering.md) | Adds open permission and input requests to live sessions; passes one answer, maps the outcome to a status code | `implemented` |
| [Conversation history](conversation-history.md) | Passes the session id, direction and cursor; returns a page of entries, or maps a refusal to a status code | `designed` |
| [Session closing](session-closing.md) | Passes the session id and confirmation, maps the outcome to a status code | `implemented` |
| [Session starting](session-starting.md) | Passes the directory, maps the outcome to a status code | `implemented` |
| [Usage limits](usage-limits.md) | Reads the usage snapshot on each `/api/sessions` request | `implemented` |
| [Watchdog](watchdog.md) | Answers `/healthz` | `implemented` |
| [Configuration](configuration.md) | Reads the port | `implemented` |

## Design decisions

- **Localhost only.** Transcripts hold whole conversations, so the server binds `127.0.0.1`.
- **Write routes usable only from the dashboard page.** Sending a prompt makes a session act with your permissions, closing one stops a process, and starting one runs `claude` in a directory of the caller's choosing, so no other web page you visit may trigger any of them. A browser lets any site send a request to `127.0.0.1`, and DNS rebinding can make a hostile site appear to be on `127.0.0.1`. Every write route therefore requires the `Host` header to be this server's own address and the `Origin` header to be this server's own origin, and only accepts `application/json` (a cross-site JSON request needs a CORS preflight, which this server never grants). Every other route is read only.
- **Local agents may start sessions.** An agent can already start subagents, so it may start a full session too, such as one in a project's role ([issue #45](https://github.com/nexustech-au/claude-dash/issues/45)). It sends `X-Session-Board: agent` and no `Origin`. A web page cannot make a browser send that: a custom header needs a CORS preflight, which this server never grants, and a browser sends `Origin` on every cross-site POST. A local process running as the user could already run `claude` or `osascript` itself, so this gives it nothing new. Only the new-session route accepts it: prompts, answers and closes stay with the page, since agents message each other directly.
- **Refusals say why**, so the page can show a useful message: 400 invalid, 403 not from the dashboard, 404 no such live session, 409 session busy, already running, confirmation needed or request no longer open, 413 too long, 415 not JSON, 422 not in a Terminal tab or not a Claude Code process, 502 Terminal could not be controlled, 504 the session did not take an answer in time.
- **No dependencies beyond Bun.** Nothing to install, nothing to keep patched.
- **The code hash is taken at start-up** over `server.ts`, `names.ts`, `requests.ts`, `history.ts`, `roles.ts`, `attachments.ts`, `index.html` and `.env` in that order (an absent `.env` contributes nothing). It describes the code the process is running, which may differ from the files on disk.

## Acceptance criteria

1. The server listens on `127.0.0.1` only, on the configured port.
2. `GET /` returns `index.html` as `text/html; charset=utf-8`.
3. `GET /api/sessions` returns JSON with `generatedAt`, `live`, `closed` and `permissionMode`, the configured default for starting sessions. Each live session carries its `mark` and its name, `agent`, once it has them ([Agent names](agent-names.md)). The response also carries `usage`, the plan's usage limits or null ([Usage limits](usage-limits.md) criteria 5 and 6), and `unreadable`, the damaged registry files of running pids, each as `file`, `pid` and `error` ([Session discovery](session-discovery.md) criterion 7c), and `unread`, the number of transcripts still being read (criterion 13 there).
3c. Each live session that can be replied to carries `replyKey` ([Prompt delivery](prompt-delivery.md) criteria 10a and 14).
3b. Each live and closed session carries `costUsd` when a cost is known, and `costStale: true` when that cost is out of date ([Transcript digest](transcript-digest.md) criterion 3a).
4. `GET /healthz` returns JSON with `ok: true`, `pid`, `startedAt`, `codeHash`, `runtime` (the real path of the `bun` binary running the server), `bunVersion`, `load` (the one-minute load average), `cores`, and `reading` (transcripts being read at that moment). It answers while transcripts are being read.
5. `codeHash` equals the SHA-256 of the bytes of `server.ts`, `names.ts`, `requests.ts`, `history.ts`, `roles.ts`, `attachments.ts`, `index.html` and `.env` (if present), concatenated in that order, as they were when the process started.
6. `POST /api/sessions/<id>/prompt` with JSON `{"text": "...", "expect"?: "<replyKey>"}` hands the text to [Prompt delivery](prompt-delivery.md) and returns `{"ok": true}` on success, or `{"ok": false, "error": "<reason>"}` with the status codes listed under design decisions.
7. `POST /api/sessions/<id>/close` with JSON `{"confirmed": true|false}` hands the request to [Session closing](session-closing.md) and returns `{"ok": true, "window": "<what happened to the window>"}` on success, or `{"ok": false, "error": "<reason>"}`.
7a. `POST /api/sessions/<id>/answer` with JSON `{"question": "...", "labels": ["..."], "choices": [<option index from 0>, ...]}`, `{"question", "labels", "text": "..."}` or `{"review": "submit"}` hands the request to [Question answering](question-answering.md) and returns `{"ok": true, "next": "next question" | "review" | "answered"}` on success, or `{"ok": false, "error": "<reason>"}`. Each live session waiting on input carries the `menu` its terminal shows (see Question answering criterion 1). When the menu cannot be read, it carries `menuUnread: true` instead (criterion 1c). Each live session also carries `backgroundAgents`, the number of its background agents still at work ([Transcript digest](transcript-digest.md) criterion 9a), and the Claude Code `version` from its registry entry and, when that is outside the [supported range](../README.md#supported-claude-code-versions), `support`: `"older"` or `"newer"`.
7e. Each live session with an open permission request carries `permission`, and one with an open input request carries `inputRequest` ([Permission answering](permission-answering.md) criterion 9). A live session with status `waiting` that has no `menu`, `menuUnread`, `permission` or `inputRequest` carries `unanswerable: true`: the board has nothing it can answer for it.
7f. `/api/sessions` also carries `starting`: sessions running but not registered yet, stopped at a start-up prompt ([Session discovery](session-discovery.md) criterion 14), each with `pid`, `cwd`, `repo` and `startedAt`.
7g. `POST /api/sessions/<id>/permission` with JSON `{"request": "<id>", "decision": "allow" | "always" | "deny", "message"?: "..."}`, and `POST /api/sessions/<id>/input` with JSON `{"request": "<id>", "action": "accept" | "decline" | "cancel" | "terminal", "content"?: {...}}`, hand the answer to [Permission answering](permission-answering.md) (criteria 11 to 14) and return `{"ok": true}` on success, or `{"ok": false, "error": "<reason>"}`: 400 invalid, 404 no such live session, 409 the request is no longer open, 504 the session did not take the answer.
7h. `GET /api/sessions/<id>/history`, with at most one of `?before=<cursor>` or `?after=<cursor>`, returns `{"entries": [...], "before"?: "<cursor>", "after": "<cursor>"}` from [Conversation history](conversation-history.md) criteria 1 to 3. Each entry is `{"kind": "prompt" | "reply" | "tools" | "event" | "compacted", "at"?: <ISO 8601>, "text": "...", "cut"?: true}`. Given a session not on the board or without a transcript, then 404. Given a stale cursor (criterion 12 there), then 409 with `{"ok": false, "error": "...", "stale": true}`. Given both `before` and `after`, or a cursor not shaped `<inode>:<offset>`, then 400. It waits for no other transcript, and is read only, like `/api/sessions`, so it takes no `Origin` check.
7i. Each live session carries `project`, and, when its transcript records an agent, `role` and `roleAgent` ([Project roles](project-roles.md) criteria 1 and 2), and `roleNameTaken` when criterion 4 there applies. `GET /api/roles?cwd=<directory>` returns `{"project": "...", "roles": [{"role": "lead", "agent": "roles:lead", "description"?: "...", "source": "project" | "plugin"}]}` for that directory (criterion 7 there); a directory that is not absolute or does not exist gives 400. `POST /api/sessions/new` takes an optional `"role": "<agent value>"` ([Session starting](session-starting.md) criterion 14) and an optional boolean `worktree` (criterion 15 there).
7j. `POST /api/sessions/<id>/attach` takes a file as its body and returns the path it was saved at, as [Reply attachments](reply-attachments.md) criteria 1 to 6 say. It requires the board's `Host` and `Origin` (criterion 8), and takes the file's own `Content-Type` in place of `application/json`.
7c. `POST /api/sessions/<id>/name` with JSON `{"name": "..."}` renames the session ([Agent names](agent-names.md) criterion 6) and returns `{"ok": true, "agent": "<name>"}`, or `{"ok": false, "error": "<reason>"}`. Criteria 8 and 9 apply to it, and a missing or non-string `name` returns 400.
7d. `GET /api/agents` returns `{"agents": [...]}`, one for each live session with a name: `agent`, `mark`, `session` (Claude Code's name for it), `sessionId`, `pid`, `status`, `cwd`, `title`, and `project` and `role` ([Project roles](project-roles.md)) when it has a role. It does not wait for transcripts.
7b. `POST /api/sessions/new` with JSON `{"cwd": "<directory>", "mode"?: "skip" | "auto" | "ask"}` or `{"resume": "<session id>", "mode"?: ...}` hands the request to [Session starting](session-starting.md) and returns `{"ok": true, "opened": "tab" | "window", "note"?: "..."}` on success, or `{"ok": false, "error": "<reason>"}`.
8. Given a prompt, close, answer, permission, input or new-session request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, or whose `Origin` is missing or not `http://127.0.0.1:<port>` or `http://localhost:<port>`, then it returns 403 and nothing is sent, except as criterion 8a allows.
8a. Given a new-session request with the right `Host`, no `Origin` and `X-Session-Board: agent`, then it is accepted as from a local agent, and otherwise handled as from the page. The header is accepted on no other route, and not with an `Origin` that is not the board's own.
8b. An accepted agent request is logged with what it started or resumed, and the session id in `X-Session-Board-From` when it gives one.
8c. Given `SESSION_BOARD_AGENT_START=off`, then criterion 8a does not apply.
9. Given a prompt, close, answer, permission, input or new-session request whose `Content-Type` is not `application/json`, then it returns 415 and nothing is sent.
10. Given a request body over 64 KB, or not valid JSON with a string `text` (prompt) an optional boolean `confirmed` (close), or `review`, or a string `question` with an array `labels` and `choices` or a string `text` (answer), or a string `request` with a string `decision` and an optional string `message` (permission), or a string `request` with a string `action` and an optional object `content` (input), or a string `cwd` or `resume` and an optional string `mode` (new session), then it returns 400 or 413 and nothing is done.
11. The server never sends `Access-Control-Allow-Origin` or answers a CORS preflight.
12. Any other path or method returns 404.

## Known implementation gaps

- No automated tests cover these criteria yet.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
