# Concept: Session starting

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Start a new Claude Code session from the dashboard, in a directory you choose, or resume a recently closed one, as a new tab in Terminal and in the permission mode you work in, so starting or picking up work does not mean switching to Terminal, opening a tab, changing directory and typing flags by hand.

## Boundaries

**Owns:**

- Checking that the requested directory is an existing absolute directory.
- Choosing the Terminal window: the frontmost one that holds a live session's tab, or the frontmost window when none does.
- Opening a new tab in that window, or a new window when a tab cannot be opened.
- Recognising the new tab, so the command is never typed into a tab that is already in use.
- For a resume: checking the session is not running and has a transcript, and taking its directory from the transcript.
- Turning the requested permission mode into `claude` flags.
- Typing `cd <directory> && claude [--resume <id>] [<permission flags>]` into the new tab's shell, with every word shell-quoted.

**Does not own:**

- Who may call it, owned by [HTTP API](http-api.md).
- The "new session" form, its directory suggestions and the resume button, owned by [Dashboard UI](dashboard-ui.md).
- The default permission mode, owned by [Configuration](configuration.md).
- Which sessions count as recently closed, owned by [Session discovery](session-discovery.md).
- Listing the new session, which [Session discovery](session-discovery.md) does once Claude Code registers it.
- Anything Claude Code asks on start-up, such as whether to trust a new folder. That appears in the new tab like any other session.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Receives a directory or a session id to resume, and a permission mode; returns where the session was opened (`tab` or `window`) or a reason for refusal | `implemented` |
| [Configuration](configuration.md) | Reads the default permission mode, `SESSION_BOARD_PERMISSION_MODE` | `implemented` |
| [Session discovery](session-discovery.md) | Resolves a session id to its transcript and its working directory, and checks it has no live process | `implemented` |
| [Session discovery](session-discovery.md) | Reads the live sessions' process ids, whose ttys (from `ps`) name the tabs a new tab should join | `implemented` |
| macOS Terminal (external) | `osascript terminal.applescript new <directory> <live session ttys>`: brings the frontmost tab holding a live session to the front of Terminal's windows, then `do script` with no tab when macOS merges new windows into tabs; otherwise Cmd-T, then `do script` in the tab with a new tty, or a new window | `implemented` |
| macOS System Events (external) | Sends Cmd-T to Terminal when macOS does not merge windows into tabs; needs Accessibility permission for the server | `implemented` |
| macOS window tabbing preference (external) | Reads `defaults read -g AppleWindowTabbingMode` (System Settings > Desktop & Dock > Prefer tabs when opening documents) | `implemented` |
| [Session discovery](session-discovery.md) | Lists the started session on a later refresh, once its registry entry exists | `implemented` |

## Design decisions

- **A worktree is Claude Code's to make.** The board passes `--worktree` on and does not create, name or clean up worktrees itself ([issue #39](https://github.com/nexustech-au/claude-dash/issues/39)). It checks only that the directory is in a git repository, since outside one the new tab would only show an error.
- **Terminal's own windows are tabs when macOS prefers tabs.** With "Prefer tabs when opening documents" set to Always (`AppleWindowTabbingMode` = `always`), a window Terminal opens with `do script` joins the front window as a tab. That is the cheapest way to a tab: no key press, no Accessibility permission, and Terminal is not brought to the front. Measured on 24-11-2026: one real window with 8 tabs gained a ninth from `do script`.
- **Otherwise a tab, by key press.** Terminal's AppleScript dictionary has no command that makes a tab: `do script` without a target opens a window. A tab is made the way you make one, by bringing Terminal to the front, waiting until it is frontmost (activation returns before it is, and a key press sent sooner goes to another application) and sending Cmd-T through System Events, which needs the server to have Accessibility permission as well as Automation permission for Terminal.
- **The new tab opens behind, and never takes your typing.** A new tab is selected when it opens, so whatever you were typing in Terminal went into it: reported on 24-11-2026, the first time the feature was used. The script notes the front Terminal window (with tabs merged, the selected tab) before opening and brings it back to the front afterwards (`set index of window id <id> to 1`), which selects that tab again.
- **Restore the front application only where the script moved it.** `do script` does not bring Terminal to the front, so on the merged-tab route nothing else is done. An earlier version watched for Terminal coming forward and brought the previous application back with `open -b`; measured on 24-11-2026, that watcher was itself what brought Terminal forward, three times in two seconds, and with it removed the previous application stayed in front for the whole 8 seconds sampled, across two starts in a row. The Cmd-T route does bring Terminal forward, because the key press must go to it, so it reads the frontmost application with `lsappinfo` first and brings it back once with `open -b <bundle id>` after typing. Neither asks for a permission.
- **A new tab joins the window your sessions are in, not whichever window is in front.** With one Terminal window of Claude sessions and another of shells or log tails, a start from the board opened its tab in whichever window you had used last, and the tab had to be dragged across. Both ways of making a tab (Cmd-T, and `do script` with tabs merged) put it in the front window, so the script first brings forward the window holding a live session's tab, makes the tab, then puts back what was in front. The server passes the ttys of the live sessions it lists. Of the tabs with those ttys, the script raises the one earliest in Terminal's window order, which is the selected tab of the frontmost window holding a session: raising it brings its window forward without changing which of its tabs is selected. Terminal's dictionary cannot say which tabs share a real window (each tab is listed as a window of one tab, and every tab reports `selected` true), so the window is chosen through one of its tabs rather than by counting tabs per window, which would need Accessibility. After the new tab is made, that tab is raised again, which selects it in place of the new one, and then the tab that was in front before, so the window you were working in is in front again. Measured on 16-12-2026: with Chrome frontmost, raising a tab in Terminal's other window put that tab first in Terminal's order without bringing Terminal in front of Chrome, and raising the first tab again restored the order. When no live session has a Terminal tab, the frontmost window is used, as before.
- **Recognise the new tab by its tty, not by counting tabs.** Terminal's AppleScript lists each native tab as a window of its own with one tab, so a window's tab count never goes up. Measured on 24-11-2026: System Events saw one window with 8 tabs where Terminal's dictionary reported 8 windows of one tab each, and a first version that waited for the front window's tab count to rise always fell back to a window. The script records every tab's tty before Cmd-T and types only into a tab whose tty is new. If none appears within 2 seconds, it opens a window with `do script` and says so, rather than typing into a tab already in use. If Terminal has no window, a window is opened directly.
- **Every word is quoted by AppleScript, not by hand.** The command typed is `cd <directory> && claude <arguments>`, with the directory and each argument passed through `quoted form of`, which produces a single-quoted shell word, so spaces, quotes and `$` in a directory name stay part of the name. They reach `osascript` as arguments, never as script source. The arguments themselves are built by the server from a fixed list, never from request text: the only request value that becomes an argument is a session id, and only after it has matched the UUID form and a transcript on disk.
- **Three permission modes, by name.** `skip` adds `--dangerously-skip-permissions`; `auto` adds `--permission-mode auto`; `ask` adds nothing, so Claude Code applies its own default from your settings. Any other value is refused. A session started with plain `claude` asked for approval on every tool call, which is not how this board's user works. The default is `auto`, the least permissive mode that does not prompt for every call; `SESSION_BOARD_PERMISSION_MODE` changes it.
- **Resume in the session's own directory, and only if it is closed.** `claude --resume <id>` is run in the working directory recorded in the session's transcript, so the resumed session sees the same project, settings and `CLAUDE.md` it had. A session id with a live process is refused, because Claude Code would start a copy of a session that is still running. A session whose directory no longer exists is refused, as a new session would be.
- **The permission mode applies to a resume too.** It is not carried over from the closed session: Claude Code does not record it in the transcript in a form this design relies on, and the mode you want now is the one on the form.
- **Only an existing absolute directory.** The server resolves the path and checks it is a directory before any key is pressed, so a mistyped path fails on the card rather than leaving a tab with a `cd` error. A path containing a control character is refused.
- **`claude` from your login shell.** The command is typed into an interactive shell in the new tab, so it finds `claude` on your own `PATH` and runs with your shell's environment, exactly as if you had typed it.
- **Suggestions come from sessions the board already knows.** The form suggests the working directories of live and recently closed sessions, most recent first. Any other directory can be typed.

## Acceptance criteria

1. Given macOS prefers tabs always and Terminal has a window, when a session is started, then a new tab opens in the Terminal window chosen as in criterion 1b, `claude` runs in it with that directory as its working directory, no key is pressed, and the response is `{"ok": true, "opened": "tab"}`.
1a. Given macOS does not prefer tabs always, Terminal has a window and the server has Accessibility permission, when a session is started, then Cmd-T opens a new tab in the Terminal window chosen as in criterion 1b, `claude` runs in it with that directory as its working directory, and the response is `{"ok": true, "opened": "tab"}`.
1b. Given a live session on the board has a Terminal tab, when a session is started or resumed, then the new tab opens in the window holding the live session's tab that is earliest in Terminal's window order, even when another Terminal window is in front. Given no live session has a Terminal tab, then it opens in the frontmost Terminal window.
2. Given macOS does not prefer tabs always and Terminal has no window, when a session is started, then a new window opens running `claude` in that directory, and the response says `"opened": "window"`.
3. Given Cmd-T produced no tab with a new tty within 2 seconds, then nothing is typed into any existing tab, a new window opens running `claude` in that directory, and the response says `"opened": "window"` with a note that a tab could not be opened, naming Accessibility when that is the reason.
4. Given a directory containing spaces, quotes or `$`, then the new shell changes into exactly that directory.
4a. After a session is started in a new tab, the Terminal tab that was selected before is selected again, in the window the new tab joined as well as in the window that was in front, the window that was in front is in front again, and the application that was frontmost before is frontmost again, so keys typed during and after the start go where they were going.
5. Given a path that is not absolute, does not exist, or is not a directory, then nothing is opened and the request is refused as invalid.
6. Given a path containing a control character, or longer than 1,024 characters, then nothing is opened and the request is refused as invalid.
7. Given macOS has not granted permission to control Terminal, then the request fails with a message saying so.
8. A path beginning with `~` is expanded to the home directory before it is checked.
9. Given mode `skip`, then the command typed is `claude --dangerously-skip-permissions`; given `auto`, `claude --permission-mode auto`; given `ask`, `claude` with no permission flag. Given no mode, then the configured default is used.
10. Given a mode other than `skip`, `auto` or `ask`, then nothing is opened and the request is refused as invalid.
11. Given a resume of a session id with a transcript and no live process, then a new tab runs `claude --resume <id>` with the permission flags, in the working directory recorded in the transcript, and the response is as in criteria 1 to 3.
12. Given a resume of a session id that is not a UUID or has no transcript, then nothing is opened and the request is refused as not found; given one with a live process, then it is refused as already running.
13. Given a resume of a session whose recorded directory no longer exists, then nothing is opened and the request is refused, naming the directory.
14. Given a new session with a `role`, one the directory's project offers ([Project roles](project-roles.md) criterion 7), then the command typed adds `--agent <agent value>` after the permission flags. Given a role the project does not offer, then nothing is opened and the request is refused as invalid.
14a. Given a resume of a session whose transcript records an agent ([Project roles](project-roles.md) criterion 1), then the command adds `--agent <that value>`, because `claude --resume` alone does not keep it. Given the recorded value does not match Project roles criterion 9, then the session is resumed without it.
15. Given a new session with `worktree: true`, in a directory inside a git repository, then the command typed adds `--worktree`, and Claude Code makes a fresh worktree of that repository for the session (in `<repository>/.claude/worktrees/`, as measured on 2.1.358). Given a directory outside a git repository, then nothing is opened and the request is refused as invalid, naming the directory: Claude Code would only print an error in the new tab. A role and a worktree may be chosen together ([Project roles](project-roles.md): a worktree belongs to its repository's project).
15a. `worktree` is ignored on a resume, which goes back to the directory the session was in.
15b. Given a new session with `worktree: true` in a directory for which neither it nor any folder above it has `hasTrustDialogAccepted: true` in `~/.claude.json`, then nothing is opened and the request is refused, saying to start a session there once and accept the trust prompt. Measured on 2.1.358: `claude --worktree` in a folder not yet trusted prints "Workspace trust not yet accepted" and exits, which closed the new tab.

## Known implementation gaps

- Other terminals: only Terminal is supported, as in [Prompt delivery](prompt-delivery.md).
- Without "prefer tabs always", Terminal comes to the front for a moment, because the Cmd-T key press has to go to it; keys typed in that moment go to Terminal. Why the restore watcher brought Terminal forward was not established; the design avoids needing it rather than explaining it.
- With "prefer tabs always", the result is reported as a tab without checking: the script trusts macOS to merge the window.
- The window is chosen through Terminal's window order, on the observation that a real window's selected tab comes before its other tabs in that order. If that does not hold, the window is still right, but the tab selected in it afterwards may be a different session's tab. With Claude sessions in more than one window, the new tab joins the frontmost of them; there is no setting for a preferred window.
- Sessions running outside Terminal (another terminal, or none) have no tab to find, so they do not affect the choice.
- The session does not appear on the board until Claude Code writes its registry entry, usually within a few seconds; the board does not track a start it asked for.
- Only sessions in the closed list (by default the last 7 days) are offered for resuming on the page; the server accepts any closed session with a transcript.
- No automated tests cover these criteria yet. On 24-11-2026 criteria 4a and 9 to 12 were checked by hand through a server on a spare port: a throwaway session made with `claude -p` was resumed with mode `skip` and ran `claude --resume <id> --dangerously-skip-permissions` in its recorded directory; a new session with mode `auto` ran `claude --permission-mode auto`; an unknown mode, a non-UUID, an unknown id and a running session were refused. Earlier that day criteria 1, 3, 4, 5 and 6 were checked by hand against a server on a spare port, and 1a by running the script's Cmd-T branch from a shell with Accessibility permission. The directory used was named `it's a $test dir`, and each started `claude` had exactly it as its working directory. On 16-12-2026 criteria 1a, 1b and 4a were checked by hand against the live server, on the Cmd-T route: with Chrome frontmost and a shell tab from Terminal's other window first in its order, a start opened its tab in the window of Claude sessions (the new tab had that window's 137 by 52 size, not the shell window's 131 by 20), Terminal's order and the Claude window's selected tab were as before, and Chrome stayed frontmost. The merged-tab route of criteria 1 and 1b was not exercised, because that Mac does not prefer tabs always.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
