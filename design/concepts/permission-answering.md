# Concept: Permission answering

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Show a permission prompt (a tool call waiting for approval, or a plan waiting to be accepted) and an MCP server's request for input on the session's card, and answer them from there. Without this, a session stopped at one of them sits under "Waiting on you" with nothing to answer, and has to be found and answered in its terminal.

## Boundaries

**Owns:**

- `dialog-hook.ts`, the command Claude Code runs for its `PermissionRequest` and `Elicitation` hooks, and what it writes, waits for and prints.
- The request mailbox in `~/Library/Caches/session-board/requests/`: one file per open request, written by the hook, and one answer file per answer, written by the server.
- Which open requests belong to which live session, and turning a card's answer into an answer file.
- What the hook entries in `~/.claude/settings.json` are, and when they may be changed. `install.sh` carries them out, as it does the status line for [Usage limits](usage-limits.md).

**Does not own:**

- Questions asked with `AskUserQuestion`, owned by [Question answering](question-answering.md). They also raise a `PermissionRequest`, which the hook leaves alone.
- Who may call it, owned by [HTTP API](http-api.md).
- The forms on the card, owned by [Dashboard UI](dashboard-ui.md).
- The label, owned by [Attention classification](attention-classification.md), which reads whether a session has an open request.
- Prompts shown before a session is registered (trusting the folder, approving a project's MCP servers). No hook runs for them, and [Session discovery](session-discovery.md) lists those sessions as `starting`.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| Claude Code hooks (external) | Runs `dialog-hook.ts` with the request as JSON on stdin; reads the decision the hook prints; stops the hook when the prompt is answered in the terminal or the hook's timeout passes | `implemented` |
| [HTTP API](http-api.md) | Supplies `permission` and `inputRequest` for live sessions; receives one answer and returns whether the session took it | `implemented` |
| [Attention classification](attention-classification.md) | Tells it which sessions have an open request | `implemented` |
| [Session discovery](session-discovery.md) | Resolves a session id to its live entry | `implemented` |
| [Service supervision](service-supervision.md) | `install.sh` registers the two hook entries and `--uninstall` removes them | `implemented` |

## How the prompts behave

Measured on Claude Code 2.1.358 in Terminal on 27-12-2026, with throwaway sessions and a hook that logged its input and waited for an answer file:

- **A permission prompt sets `waitingFor: "permission prompt"`**, not `input needed` as on 2.1.327. Bash, MCP tool calls and plan approval (`ExitPlanMode`) all do. `AskUserQuestion` also raises a `PermissionRequest` hook, but the registry says `input needed` for it.
- **The `PermissionRequest` hook runs while the terminal prompt is shown.** Both are open at once, and whichever answers first wins. A hook that prints `{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}` 30 seconds after the prompt opened closed the prompt and the tool ran. `"behavior": "deny"` with a `message` did not run the tool, and the session was given the message and carried on.
- **Answering in the terminal stops the hook.** Claude Code sent it SIGTERM, and an answer written afterwards was never read.
- **The hook's timeout stops it and leaves the prompt open.** With a 20-second timeout the hook got SIGTERM after about 19 seconds; the terminal prompt stayed, and answered normally.
- **A plan is approved only with its input.** For `ExitPlanMode`, `{"behavior": "allow"}` was taken by Claude Code and the prompt stayed open, with or without `updatedPermissions` setting a mode. `{"behavior": "allow", "updatedInput": <the hook's tool_input>}` approved the plan, and the session went on in the default mode, asking before the next command. `deny` with a message kept it planning, and Claude revised the plan using the message.
- **Parallel tool calls are asked one at a time.** Two Bash calls in one message raised one hook; the second hook started only once the first prompt was answered.
- **The hook's input** carries `session_id`, `cwd`, `permission_mode`, `tool_name`, `tool_input` (for Bash `command` and `description`; for `ExitPlanMode` `plan` and `planFilePath`; for an MCP tool its arguments) and, when the prompt offers "don't ask again", `permission_suggestions` (for example `{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "curl -sI https://example.com"}], "behavior": "allow", "destination": "localSettings"}`). An MCP tool call adds `mcp_server: {name, source}`. `ExitPlanMode` had no suggestions.
- **The `Elicitation` hook runs before the input form is shown, and the session waits for it.** While it ran, the registry said `busy` with no `waitingFor`, and the terminal showed "running Elicitation hook" and no form. When the hook ended without an answer, the form appeared and the registry said `waiting` / `input needed`. Its input carries `mcp_server_name`, `message`, `mode` (`form`) and `requested_schema` (a JSON Schema object of flat properties: string, string with `enum`, integer with `minimum`, boolean, and `required`).
- **The input form in the terminal** is a list of fields (`Colour*:   ▸ not set`), then "Accept    Decline", with the footer `↑/↓ to navigate · backspace to unset · → to expand · esc to cancel`. Keys sent to it were taken as field input and escape did not close it, so it is not answered by key presses.
- `Notification` hooks also fire, with `notification_type` `permission_prompt` or `elicitation_dialog`. They carry no request, so they are not used.

## Design decisions

- **Hooks, not the screen.** A hook gets the request as structured data and answers without key presses, so there is no layout to read and nothing to misanswer when the screen changes. This is unlike [Question answering](question-answering.md), where no hook carries the open question's answer path.
- **Files, not HTTP, between hook and server.** The hook writes its request to the mailbox and polls for an answer file. A pending request survives the server restarting (the [Watchdog](watchdog.md) restarts it whenever its code changes), and the hook needs no route the dashboard page would also have to guard. The folder is created `0700` and every file in it `0600`.
- **The hook decides what an answer means.** An answer file carries a decision word (`allow`, `always`, `deny`) and an optional message, or an action and field values. The rules for "always" come from the hook's own copy of `permission_suggestions`, never from the answer, so a written answer can approve one request but cannot add a rule Claude Code did not offer.
- **One answer is taken once.** The hook claims an answer by renaming it to `<id>.taken.json`; the server withdraws one by renaming it to `<id>.withdrawn.json`. A rename succeeds only once, so an answer the server reports as not taken was never applied.
- **A permission hook waits as long as the prompt is open.** The prompt stays usable in the terminal while the hook waits, and a hook that is stopped changes nothing, so waiting costs only a sleeping process. The hook's timeout is 24 hours. A session left at a prompt for longer falls back to the terminal, and its card says so (criterion 15).
- **An input hook waits only when someone can answer on the board, and not for long.** It holds back the terminal form while it waits, which a permission hook does not. It therefore waits only when the board answers `/healthz`, only for a schema the card can show as a form, and for at most 10 minutes; then the form appears in the terminal. The card can release it sooner ("Answer in the terminal").
- **Questions are left to question answering.** The hook exits at once, printing nothing, for `AskUserQuestion`, so the terminal menu and its screen-read answering work as before.
- **A request is open while its hook is alive.** The hook removes its file when it ends, but a hook killed outright cannot, so the server checks the hook's pid and the process start time it recorded before showing a request, and deletes the file of a dead one. Nothing here reads the registry's `waitingFor`, which has changed meaning between versions.
- **The card sees a shortened copy of the request.** Each string in the tool input is cut to 4,000 characters, and the input is cut to 16 KB, before it is written to the mailbox; the hook answers from the original.

## Acceptance criteria

1. Given `dialog-hook.ts` is run for `PermissionRequest` with a `tool_name` other than `AskUserQuestion`, then it writes `<request id>.json` to the mailbox with `kind: "permission"`, the `session_id`, its own pid and start time, the time, `tool_name`, the shortened `tool_input`, `mcp_server` when given, and the rules of `permission_suggestions` as text (`Bash(curl -sI https://example.com)`, or the tool name alone when a rule has no `ruleContent`). The folder is `0700` and the file `0600`, written through a temporary file whose name does not end in `.json`.
2. Given `tool_name` is `AskUserQuestion`, or the input is not a JSON object with a string `session_id`, then the hook prints nothing, writes nothing and exits 0 at once.
3. Given an answer file `<request id>.answer.json` appears, then the hook renames it to `<request id>.taken.json`; if the rename succeeds, it reads it, removes its request file and the taken file, prints the decision and exits 0. `allow` prints `{"behavior": "allow"}`; `always` prints `{"behavior": "allow", "updatedPermissions": <its own permission_suggestions>}`; for `ExitPlanMode` both also carry `"updatedInput": <its own tool_input>`; `deny` prints `{"behavior": "deny", "message": <the message, or "Denied from the session board.">}`, each inside `{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": …}}`.
4. Given an answer file that is not a JSON object with a known decision (or, for an input request, a known action), then the hook removes it and keeps waiting. Given `always` for a request with no suggestions, then it is treated as `allow`.
5. Given the hook gets SIGTERM, SIGINT or SIGHUP, or its parent process is gone, or it has waited 24 hours (a permission) or its input wait (criterion 7) has passed, then it removes its request file, prints nothing and exits 0.
6. Given `dialog-hook.ts` is run for `Elicitation` in `form` mode with a schema of supported fields, then it first checks the board answers `GET http://127.0.0.1:<port>/healthz` within 1 second (the port from `.env` beside it, or 7377). If it does, it writes a request with `kind: "input"`, the server name, the message, the fields and the time it will stop waiting, and waits as in criteria 3 to 5. If it does not, or the mode is not `form`, or any field is unsupported, then it prints nothing and exits 0 at once, so the terminal form appears without delay.
6a. Supported fields are the properties of an object schema that are: a string, with optional `title`, `description`, `minLength`, `maxLength`, `format` and `default`; a string with `enum` (and optional `enumNames`) or with `oneOf` items of `const` and `title`, as a choice; a number or integer, with optional `minimum`, `maximum` and `default`; a boolean, with optional `default`; or an array whose `items` has `enum` or `anyOf` items of `const` and `title`, as several choices. `required` names the required fields.
7. An input hook waits at most 10 minutes for an answer.
8. Given an input answer, then the hook prints `{"hookSpecificOutput": {"hookEventName": "Elicitation", "action": <action>, "content": <values>}}` for `accept`, the same without `content` for `decline` and `cancel`, and nothing for `terminal`, which hands the request back to the terminal form.
9. Given a live session and a request file for its session id whose hook pid is running with the recorded start time (within 5 seconds), then `/api/sessions` gives the session `permission` (kind `permission`) or `inputRequest` (kind `input`): the request id, its time, and for a permission the tool, the MCP server, the shortened input, and the "always" rules if any; for input the server, the message, the fields and when the hook stops waiting. Given several, then the oldest is given.
10. Given a request file whose hook is not running, or not with the recorded start time, then it is not given, and it is deleted with any answer file once it is more than 10 seconds old.
11. Given `POST /api/sessions/<id>/permission` with `{"request": "<id>", "decision": "allow" | "always" | "deny", "message"?: "..."}` for an open request of that live session, then the server writes `<request id>.answer.json` (through a temporary file) and waits up to 5 seconds for the hook to take it. Given it is taken and the request file gone, then the request returns `{"ok": true}`.
11a. Given `always` for a request with no "always" rules, or a decision that is not one of the three, or a `message` with any decision but `deny`, then nothing is written and the request is refused as invalid. The message has line breaks replaced by spaces and control characters removed, and is at most 1,000 characters.
12. Given `POST /api/sessions/<id>/input` with `{"request": "<id>", "action": "accept" | "decline" | "cancel" | "terminal", "content"?: {...}}` for an open input request of that session, then values are checked against its fields: every required field present, each value of its field's type, a choice one of its values, numbers within their bounds, strings within their lengths, no field not in the schema, and `content` only with `accept`. A valid answer is written and taken as in criterion 11; anything else is refused as invalid and nothing is written.
13. Given the session is not live, then nothing is written and the request returns 404. Given the request id is not an open request of that session, then nothing is written and it returns 409, saying the request is no longer open (answered in the terminal, or its hook ended).
14. Given the hook has not taken the answer after 5 seconds, then the server renames the answer to `<request id>.withdrawn.json` and deletes it. If that rename succeeds, the request fails, saying the session did not take the answer and nothing was answered. If it fails, the hook took the answer, and the request returns `{"ok": true}`.
15. Given a live session with status `waiting` and `waitingFor` `permission prompt` and no open request, then `/api/sessions` gives it `unanswerable: true` ([HTTP API](http-api.md) criterion 7e), and its card says the board has no request for it from Claude Code's hook and to answer it in its terminal.
16. Given `install.sh`, then `~/.claude/settings.json` has, under `hooks`, one `PermissionRequest` entry and one `Elicitation` entry whose command is `"<bun path>" "<repo>/dialog-hook.ts"`, with `timeout` 86400 for `PermissionRequest` and 660 for `Elicitation`. Entries whose command ends in `/dialog-hook.ts"` are this project's and are replaced; every other hook and setting is kept unchanged.
17. Given `install.sh --uninstall`, then this project's hook entries are removed, and a hook event left with no entries is removed. Given `~/.claude/settings.json` is not valid JSON, then it is left unchanged and `install.sh` says so.

## Known implementation gaps

- Sessions started before the hooks were installed run without them. Claude Code reads hooks at start-up, so those sessions get `unanswerable` (criterion 15) until they are restarted or resumed.
- An approved plan goes on in the default mode, which asks before each tool call. The terminal's "Yes, and use auto mode" is not offered.
- "Yes, and switch to auto mode" and "tab to amend" are not offered.
- `url`-mode input requests (an MCP server asking you to open a page) and schemas with unsupported fields are left to the terminal (criterion 6).
- After its 10-minute wait, an input request is shown in the terminal form, which the board cannot read or answer. The card then says it could not read it ([Question answering](question-answering.md) criterion 1c).
- Only Terminal sessions were measured. The hooks do not depend on the terminal, but the card's other actions do.
- `test/permission-requests.test.ts` (`bun test`) covers criteria 1 to 8 by running `dialog-hook.ts` against a temporary mailbox, and criteria 9 to 12, 14, 16 and 17 against `requests.ts`. Criteria 13 and 15 have no automated tests. `test/waiting-sessions.test.ts` covers the `unanswerable` flag of criterion 15.
- Checked end to end on 27-12-2026 on Claude Code 2.1.358, through the card on the Android emulator against a throwaway session using `dialog-hook.ts`: a Bash call allowed (it ran), an MCP tool call allowed, an MCP input form submitted (the server received exactly the values entered), and a plan sent back with a reason (Claude revised it). Approving the plan from the card exposed that `allow` alone does not approve a plan; the fix (criterion 3) was checked with a stand-in hook printing the same output, and on 28-12-2026 through the card: "Approve plan" took a throwaway session out of plan mode, and the Bash call that followed was allowed from the same card and ran.
- The 24-hour timeout has not been seen to run out. A hook with it was seen waiting more than 2 minutes.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
