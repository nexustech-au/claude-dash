# Concept: Prompt delivery

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Send the next prompt to a session that is waiting on you, from the dashboard, without finding and switching to its terminal tab. The prompt arrives exactly as if it had been typed into that tab.

## Boundaries

**Owns:**

- Checking that the target is a live, idle session.
- Finding the session's terminal tab from its process.
- Cleaning the text so it can only ever be typed as text.
- Typing the text into the tab and submitting it.

**Does not own:**

- Who may call it and from where, owned by [HTTP API](http-api.md).
- The composer on the card, owned by [Dashboard UI](dashboard-ui.md).
- What the session does with the prompt, which is Claude Code's normal handling of typed input, including its own permission prompts.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Receives a session id and prompt text, returns success or a reason for refusal | `implemented` |
| Claude Code session registry (external) | Reads the session's `pid` and `status` at the moment of sending | `implemented` |
| [Session discovery](session-discovery.md) | Resolves a session id to its live entry by the same rule the dashboard lists it with | `implemented` |
| macOS Terminal (external) | `osascript terminal.applescript`: finds the tab whose `tty` matches and runs `do script <text> in <tab>` | `implemented` |
| Other terminals (iTerm2, tmux, editor terminals) (external) | Would deliver to sessions not running in Terminal | `designed` |

## Design decisions

- **Type into the terminal, not into Claude Code's peer-messaging socket.** Typed text is recorded as an ordinary user prompt and treated as coming from you. The peer socket (`/tmp/cc-socks/<pid>.sock`) is an undocumented internal protocol, and a message arriving through it is presented to the receiving session as coming from another agent, not from you.
- **Find the tab by tty.** The registry gives the session's `pid`; `ps` gives the process's tty; Terminal reports each tab's `tty`. No window titles or positions are involved.
- **Type the text, pause, then submit with a carriage return on its own.** In Claude Code's input box a line feed adds a line and a carriage return submits. A carriage return that arrives in the same burst as the text is read as part of a paste and adds a line instead of submitting: sent that way, a 70-character prompt sat unsubmitted in the input box. `terminal.applescript` therefore types the text, waits 0.4 seconds, and sends the carriage return as a separate write. The line feed `do script` appends to each write is dropped (trailing whitespace) or lands in the empty box after submission. Measured on Claude Code 2.1.325 and Terminal on 16-11-2026.
- **Confirm the submission, and press Return again until it lands.** A fixed pause is not enough for a long reply: on 28-12-2026, on Claude Code 2.1.358, a 6,000-character reply sent with the 0.4-second pause sat unsubmitted in the input box, folded into a `[Pasted text … +3 lines]` placeholder. Claude Code was still taking the text in as a paste when the carriage return arrived, and took it as part of the paste. 60- and 1,500-character replies were submitted. After typing, the server therefore watches for the prompt to be recorded: the session's `replyKey` changes, or its registry status changes from what it was. If neither happens within 1.5 seconds it sends another carriage return, up to three more times. A carriage return in an empty input box does nothing, so one sent just after a late submission is harmless. If the reply is still not recorded, the request fails, saying the reply was typed into the terminal but not submitted, so the page never shows a reply as sent when it is still sitting in the terminal.
- **Long replies arrive as a paste.** Claude Code wraps a long burst of input in `<pasted_content>`, as it does for anything you paste yourself. A 42-line, 2,300-character reply was recorded that way, while two-line replies were recorded as plain prompts. The receiving session treats pasted content as material you supplied rather than as instructions you typed, so a long reply should be written as a request about the pasted material.
- **Only sessions at the prompt: `idle` or `shell`.** A busy session is mid-turn; typing into it mixes your prompt with whatever it is doing. `shell` is not a different state of the prompt: Claude Code writes it in place of `idle` while a background bash task it started is still running (read from the 2.1.331 binary on 25-11-2026). The input box is open and waiting for you exactly as when idle, so it is replied to the same way. The check is made against the registry at the moment of sending, not against the dashboard's last refresh.
- **The page must not offer a reply this concept would refuse.** Whether a session can be replied to is owned here, not inferred from the attention label. It is published per session as `canReply`, true only when the registry status is `idle` or `shell`, and [Dashboard UI](dashboard-ui.md) shows its composer on that and nothing else. The label is an approximation of what a session needs from you; replyability is a precondition this concept enforces. Deriving the button from the label let a `shell` session, which is labelled idle, show a reply box that was then refused as busy. (That refusal was itself wrong, since a `shell` session is at the prompt; see the changelog entry of 25-11-2026. Owning the condition here is what let it be corrected in one place.)
- **Resolve the session the same way the dashboard lists it.** The registry can hold a stale entry whose pid has been reused, and a resumed session can have two entries for one session id. Resolving a session id by taking the first registry file that matched it sent a reply at whichever entry the filesystem happened to list first: on 16-11-2026 a reply to a live, idle session resolved to a months-old entry whose pid now belonged to Terminal.app, was refused for having no terminal, and never reached the session that was waiting. Delivery therefore resolves a session id through the same rule as [Session discovery](session-discovery.md) — live, a `claude` process, newest entry for that id — so what the card shows and what receives the reply cannot disagree.
- **Text only, never keys.** Control characters other than line feed and tab are removed, so a pasted Escape, Ctrl-C or terminal escape sequence cannot act as a key press.
- **Arguments, not a shell.** `osascript` is spawned with the tty and text as separate arguments, so nothing in the prompt is ever interpreted by a shell or by AppleScript source.

## Acceptance criteria

1. Given a live session with status `idle` whose process runs in a Terminal tab, when a prompt is delivered, then the session's transcript records it as one user prompt identical to the cleaned text, and the session starts a turn.
2. Given text with several lines, then the recorded prompt keeps the line breaks and is submitted once, at the end.
3. Given `\r\n` or `\r` inside the text, then each becomes a line break, not a submission.
4. Given control characters other than line feed and tab (for example `\x1b`, `\x03`, `\x04`), then they are removed before sending.
5. Given text that is empty after cleaning and trimming, then nothing is sent and the request is refused as invalid.
6. Given text longer than 20,000 characters, then nothing is sent and the request is refused as too long.
7. Given a session id that is not in the registry, or whose `pid` is not running, then nothing is sent and the request is refused as not found.
8. Given a session id whose only live registry entry holds a `pid` that is no longer the process the registry recorded (see [Session discovery](session-discovery.md) criterion 3), then nothing is sent and the request is refused as not found.
9. Given a session id with two live registry entries, then the prompt is delivered to the process in the entry with the later `startedAt`, which is the one [Session discovery](session-discovery.md) lists.
10. Given a session whose registry status is neither `idle` nor `shell`, then nothing is sent and the request is refused as busy. This includes `busy`, `waiting` and any unrecognised status.
10b. Given a session whose registry status is `shell`, then the prompt is delivered as for `idle`.
10c. Given a session whose registry status is `busy`, whose main thread has ended its turn and which has a background agent running ([Attention classification](attention-classification.md) criterion 2c), then the prompt is delivered as for `idle`. Claude Code takes typed input while background agents run.
10a. `canReply` is published for every live session and is true exactly when the registry status is `idle` or `shell`, or criterion 10c holds, so no session the page offers a composer for can be refused by criterion 10. A session that can be replied to also carries `replyKey`, which changes whenever its main thread records anything.
11. Given a session whose tty matches no Terminal tab, then nothing is sent and the request is refused, saying the session is not in a Terminal tab.
12. Given macOS has not granted permission to control Terminal, then the request fails with a message saying so.
13. After a delivery, the session's input box is empty.
13a. Given the carriage return after the text is not taken as a submission (for example because the text is long enough to still be arriving as a paste), then the server sends another carriage return, up to three more times, each after 1.5 seconds in which neither the session's `replyKey` nor its registry status changed. A reply is reported as sent only once one of them has changed.
13b. Given the reply is still not recorded after the last carriage return, then the request fails with 502 and `typed: true`, saying the reply is in the session's terminal but was not submitted. The page then clears the text box, so sending again cannot type the reply a second time, and keeps the message on show.

14. Given a reply request with `expect`, when it differs from the session's current `replyKey`, then nothing is sent and the request is refused with 409, saying the session has moved on, and the response carries the current `replyKey`.
14a. Just before typing, after finding the session's Terminal tab, the server checks the session again. Given it is no longer the same process, can no longer be replied to, or its `replyKey` has changed since the request was checked, then nothing is typed and the request is refused with 409 (carrying the new `replyKey` when there is one). This stops a reply written to one prompt from being typed into a later one, for example when a background agent finishes and wakes the session in the moment between the check and the keystrokes. A change after typing has begun is not caught.
14b. Given a reply request without `expect`, then criterion 14 does not apply; criterion 14a still does.
14c. Given the session's transcript has not been fully read, then the request waits for it before the check in criterion 14, so a reply is never judged on a partly read transcript.

## Known implementation gaps

- Other terminals: only Terminal is supported. Sessions in iTerm2, tmux or an editor's terminal are refused (criterion 11).
- Text already typed but not submitted in the tab's input box is not cleared first; the delivered prompt is appended to it.
- A text that starts with `/` runs as a slash command and one that starts with `!` runs as a shell command, exactly as if typed. This is deliberate (it is your input), but the dashboard does not warn about it.
- No automated tests cover these criteria yet. On 16-11-2026 criteria 1 to 7 and 13 were checked by hand through the running service against a disposable session, and criterion 10 against a busy session. Criteria 8 and 9 were checked the same day against a stale registry entry whose pid had been reused, and criterion 10a by running the server against a crafted registry under a temporary `HOME` holding `idle`, `busy`, `shell` and an unrecognised status. Criterion 10b was checked on 25-11-2026 on Claude Code 2.1.331: a reply sent from the dashboard to a session whose status was `shell` (idle, with a background `sleep` running) arrived as its prompt.
- Criteria 13a and 13b were checked on 28-12-2026 on Claude Code 2.1.358 against a throwaway session, through the running service. 6,000- and 12,000-character replies were each recorded once and whole, and the server log showed Return pressed a second time for one of them. The page's side of 13b (dashboard-ui 14p) was checked on the Android emulator with the server's `typed` refusal put in place of the real response. The failure itself, Return never taking, was not produced.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
