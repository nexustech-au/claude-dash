# claude-dash

A local dashboard for every Claude Code CLI session on your Mac. See which ones need you, read what each was doing, and reply, answer, start, resume or close them, all from one page. It works from a phone on the same machine too.

<img src="docs/board-phone.png" alt="The session board on a phone: the header with counts and the 5-hour and weekly usage meters, column tabs for Waiting on you, Working and Idle, and a session card showing its title, the last prompt, the last reply formatted as Markdown, and reply and copy-resume buttons" width="320" align="right">

**What it does**

- Groups your open sessions into **Waiting on you**, **Working** and **Idle**, refreshing every 5 seconds.
- Shows each session's AI title, your last prompt, its last reply (as formatted Markdown), the tickets it mentions and its cost, so you know what a tab is doing without opening it.
- **Reply** to a waiting or idle session, and **answer** the multiple-choice questions Claude asks, from its card. The board types into the session's Terminal tab, exactly as if you had.
- **Approve or deny** permission prompts and plans, and fill in an MCP server's request for input, from the card, through Claude Code's hooks.
- **Open** any card full screen to read a long reply in full and write a long answer.
- **Start** a new session, or **resume** a closed one, in a new Terminal tab, in the permission mode you pick.
- **Close** a session, stopping it and closing its tab. The conversation stays on disk and can be resumed.
- Puts a coloured **marker** on each card and at the start of its Terminal tab's title, so you can find the tab.
- Shows how much of your plan's **five-hour and weekly usage limits** you have used, and when each resets.
- **Filter** across all of it, so typing a ticket key finds every session working on that ticket.

Nothing leaves your machine. The server listens on `127.0.0.1` only and reads files Claude Code already writes.

<br clear="right">

## Why this exists

I run a lot of Claude Code sessions at once, each in its own terminal tab. Most of them sit there for one of two reasons. Either the session is blocked waiting on something (a reply from another team, a change window, a ticket), or I've lost track of what it was doing and I won't close it in case I lose the context for a job I'm still on the hook for. Ten or more open tabs is normal, and working out which one needs me meant clicking through all of them.

The Claude desktop app would solve some of this, but it isn't always an option: plenty of workplaces only allow the CLI. So this is a small, locally hosted dashboard that reads what Claude Code already writes to disk and shows every session on one page.

Claude Code already writes a short AI title for each session and a "while you were away" summary. They're a good answer to "what was this tab doing?", but they're stuck inside each tab. The dashboard puts them side by side.

## Using it

### The columns

- **Waiting on you**: Claude Code says the session is waiting on you (a question it asked with options, a permission prompt or another dialog), or the session is idle and the last paragraph of its last reply asks you something, either as a question or with a request such as "let me know" or "needs your approval".
- **Working**: the session is busy.
- **Idle**: the session is at its prompt and isn't asking anything. A session with a background task still running counts as idle, and its card says so.

On a narrow screen one column shows at a time: swipe between them, or tap the tabs above them.

### Cards

Each card shows the session name and repository, its marker, the AI title (hover or tap it for the latest away summary), the last thing you asked, the ticket keys it mentions most recently, how long since anything happened, the cost so far, and the last reply. The reply is formatted as Markdown, with Mermaid diagrams drawn, or shown as raw text with **formatted replies** off. Drawing a diagram fetches the Mermaid library from jsDelivr, pinned by hash, the first time one is shown; offline, a diagram stays as its source. A long reply is cut on the card, with a **show full reply** link.

**Reply** (on waiting and idle cards): type the next prompt and press **Send** or Cmd+Enter. The dashboard types it into that session's Terminal tab and submits it, as if you had typed it in the tab. What you've typed survives refreshes. A busy session can't be sent to until it's idle again.

**Questions**: when Claude asks a question with options, the card shows it as the terminal does, one question at a time, with the same options and a box to type your own answer. Choose and press **Answer**, and the dashboard presses the keys in that session's tab. At the end, **Submit answers** lists your answers. The question is read from the Terminal tab's text, because Claude Code only writes it to the transcript once it has been answered.

**Permission prompts and input requests**: when a session asks to run a tool, or to go ahead with a plan, its card shows the command, file or plan in full, with **Allow**, **Always allow** (when the terminal would offer "don't ask again") and **Deny**, with an optional reason Claude is told. When an MCP server asks for input, the card shows its form. These come from `dialog-hook.ts`, which `install.sh` registers as Claude Code's `PermissionRequest` and `Elicitation` hook. It hands the request to the board and waits; the prompt stays usable in the terminal meanwhile, and whichever answers first wins. Sessions started before the hook was installed need restarting (or resuming) to pick it up.

**Start-up prompts**: a session stopped at "Trust this folder?" or at a project's new MCP servers is not registered yet, so it has no card of its own. It shows under **Waiting on you** as "Starting", with its directory, to answer in its terminal.

**⤢** opens the card full screen on a phone, or as a large window on a wider screen. It shows the whole last reply and prompt, with the card's reply box made larger. Whatever you've typed moves with it. Scroll up to read back through the conversation: your earlier prompts, Claude's earlier replies, a line for each stretch of tool calls, background tasks finishing, and where the conversation was compacted. Earlier messages load a page at a time as you reach the top, and new ones appear as the session works.

**📎** in a reply box attaches an image or PDF, such as a screenshot from your phone. It is saved on the Mac under `~/Library/Caches/session-board/attachments/` for 7 days, and its path goes into your reply, so Claude reads it like any file you name.

**Roles.** A session run as a Claude Code agent (`claude --agent lead`) holds that role on its project, which is the repository's main working tree, worktrees included. The card and the tab title show the marker and name, then the project and role (`🟠 Ginny · bookkee.dev lead`). The first session in a role gives the role its name on this machine; later sessions in that role take the same name and marker, and renaming one renames the role. To use the same name on every machine, commit `.claude/roles.json` to the project: `{"roles": {"lead": {"name": "Ginny", "mark": "🟠"}}}`. The **+** form offers the project's own `.claude/agents/` and the agents of the plugins in `ROLE_PLUGINS` as roles, and resuming a session puts it back in its role.

**×** stops that session's Claude process, and anything it started, and closes its Terminal tab. An idle session closes straight away; one that is waiting on you or still working asks first. The conversation isn't lost: tick **show recently closed** to see sessions closed in the last 7 days, with **resume** to bring one back and **copy resume** to copy `claude --resume <session id>`. That's what lets you close tabs you're only keeping open "just in case".

### The header

- **new session** asks for a directory (it suggests the ones your sessions run in, and remembers the last one) and a permission mode: **Auto** (`--permission-mode auto`), **Skip all prompts** (`--dangerously-skip-permissions`) or **Ask for each tool** (Claude Code's default). **Start** opens a new tab, behind the selected one, in the Terminal window that holds your live sessions (or the frontmost window, if none of them is in Terminal) and runs `claude` there. Pick a closed session in the same form to resume it in the directory it ran in.
- **Usage meters** show the five-hour (**5h**) and weekly (**7d**) limits as a bar and percentage, amber from 75 % and red from 90 %. Hover or tap one for when it resets and how old the figure is. The figures come from Claude Code's status line (see [How it works](#how-it-works)). They update while any session is running, and dim after 30 minutes without one.
- The **filter** box searches names, repositories, titles, summaries, prompts and tickets.

## How it works

The dashboard sends nothing off the machine. The server only listens on `127.0.0.1`, and apart from the actions you take on the page, it only reads local files.

| Source | What it provides |
| --- | --- |
| `~/.claude/sessions/<pid>.json` | Every running session: name, working directory, status (busy, idle, waiting) |
| `~/.claude/projects/*/<session id>.jsonl` | Each session's transcript: AI title, away summaries, last prompt, last reply, cost |
| Claude Code's status line | The plan's usage limits and each session's running cost, saved by `statusline.ts`, which prints nothing and makes no request. Claude Code takes the figures from its normal API replies, so no extra call is made |
| Terminal (AppleScript) | The tab whose tty matches a session's process: for typing a reply, reading a question, marking the title and closing it |

The session files and transcripts are Claude Code's own internal state, not a documented interface, so a Claude Code release can change them and break the dashboard. Where versions have been seen to differ, [`design/README.md`](design/README.md) records it. It is currently checked against Claude Code 2.1.337.

Sending a reply makes a session act with your permissions, closing one stops a process, and starting one runs `claude` in a directory. So these routes only accept requests from the dashboard page itself: they check the `Host` and `Origin` headers and only accept JSON, which stops another website you visit (or one using DNS rebinding) from using them. Replies are typed with control characters removed, so a reply can only ever arrive as text.

Three pieces run on macOS:

- `server.ts` is a [Bun](https://bun.sh) server. `/` serves the dashboard and `/api/sessions` the data as JSON. `POST /api/sessions/<id>/prompt`, `/answer` and `/close` reply to, answer and close a session, `POST /api/sessions/<id>/name` renames one, `GET /api/agents` lists who each name is, `POST /api/sessions/new` starts or resumes one, and `/healthz` reports the process id, start time, a hash of the code and `.env` it loaded, the `bun` it runs on, the machine's load and how many transcripts it is reading.
- `local.session-board` is a per-user LaunchAgent that runs the server. It starts at login, and launchd restarts it whenever it exits.
- `local.session-board.watchdog` is a second LaunchAgent that runs `watchdog.sh` every 30 seconds and whenever `server.ts`, `names.ts`, `index.html` or `.env` changes. It restarts the server if `/healthz` stops answering (after a minute from starting, or five minutes when the machine is overloaded), the hash no longer matches the files on disk, or `bun` has been upgraded since the server started, so editing the code or settings reloads the dashboard within seconds, and a Homebrew upgrade of `bun` does not leave it unable to control Terminal.

Both agents run as you, only while you're logged in. There is no system-wide daemon and nothing needs `sudo`.

## Requirements

- macOS, with sessions running in Terminal
- [Bun](https://bun.sh) on your `PATH`
- Claude Code CLI. The usage meters need a Claude subscription; with an API key, Bedrock or Vertex they don't appear.

## Install

```sh
git clone git@github.com:nexustech-au/claude-dash.git ~/.claude/tools/session-board
cd ~/.claude/tools/session-board
cp .env.example .env    # then edit .env
./install.sh
```

Open <http://127.0.0.1:7377>.

The first reply you send makes macOS ask whether `bun` may control Terminal. Allow it. To change your mind later, see System Settings > Privacy & Security > Automation.

**new session** opens a tab without any further permission when System Settings > Desktop & Dock > "Prefer tabs when opening documents" is set to Always. Otherwise it presses Cmd-T in Terminal, which needs `bun` to be allowed under System Settings > Privacy & Security > Accessibility; without that it opens a new window instead and says so.

`install.sh` copies `.env.example` to `.env` if you haven't made one. It fills your paths into the two templates in `launchd/`, writes them to `~/Library/LaunchAgents`, and loads them. It also sets `statusLine` in `~/.claude/settings.json` to run `statusline.ts` every 60 seconds, for the usage meters. If you already have a status line it leaves yours alone and prints how to add `statusline.ts` to it. It adds `dialog-hook.ts` under `hooks` for `PermissionRequest` and `Elicitation`, beside any hooks you already have. Run it again after moving the folder or changing the templates. macOS will show a "Background Items Added" notice the first time.

The clone can live anywhere. `~/.claude/tools/session-board` is only a suggestion.

To open the board from a phone or tablet, make port 7377 reachable from it (for example with an SSH tunnel, or `adb reverse tcp:7377 tcp:7377` for an Android device on USB) and use `http://localhost:7377`. The write routes only accept the `127.0.0.1` and `localhost` addresses.

## Configure

Settings go in `.env`, which git ignores. `.env.example` lists them:

| Setting | Default | Purpose |
| --- | --- | --- |
| `TICKET_PREFIXES` | any `ABC-123` key | Comma-separated ticket prefixes to show on cards, e.g. `ABC,OPS`. A prefix matches with or without a hyphen, so `OPS` matches both `OPS-12` and `OPS0012345`. Left unset, any Jira-shaped key matches except a stop list of prefixes that aren't ticket systems, so `SHA-256` and `RFC-2119` aren't shown as tickets. Setting this turns the stop list off. |
| `SESSION_BOARD_PORT` | `7377` | Port to listen on |
| `SESSION_BOARD_RECENT_DAYS` | `7` | How far back the closed list goes |
| `SESSION_BOARD_PERMISSION_MODE` | `auto` | Default permission mode for sessions started or resumed from the board: `skip`, `auto` or `ask`. The page then remembers your last choice. |
| `SESSION_BOARD_TAB_MARKS` | `on` | Set to `off` to leave Terminal tab titles alone. Sessions then have no markers or names |
| `SESSION_BOARD_AGENT_START` | `on` | Set to `off` so that only the dashboard page can start sessions, not local agents |
| `ROLE_PLUGINS` | (none) | Comma-separated plugins whose agents are offered as role templates for every project |

Saving `.env` restarts the server with the new values.

### Recommended global instructions for Claude Code

The board shows each session's last reply as formatted Markdown, where only `[text](https://…)` links are clickable. A bare `#21` or a plain URL stays as text. To get a link you can click from a card straight to a pull request Claude has opened, add this to your own `~/.claude/CLAUDE.md`, which every Claude Code session reads:

```markdown
## Pull request links

Whenever you create a pull request, or refer to one in a reply, write it as a Markdown link with its full URL: `[PR #21](https://github.com/owner/repo/pull/21)`, or `[#21: Title](https://github.com/owner/repo/pull/21)` when the title helps. Never give a bare `#21` or a bare URL. Take the URL from `gh pr create` or `gh pr view --json url`; never build it by guessing the owner or repo. The same goes for issues, commits and other GitHub pages you name.
```

Each session on the board has a name, such as 🟠 Ginny, which you change by clicking it. To be able to say "tell Ginny the release is out" to any session, add this too:

```markdown
## Agent names

When I call another agent by a name, such as "tell Ginny...", find who that is with `curl -s http://127.0.0.1:7377/api/agents`. Match `agent`, ignoring case, and send the message to the agent whose Claude Code name is `session` (or `sessionId` when two share it). Your own name is the entry with your session id. If no entry matches, say so; do not guess.
```

Agents can also start a session, or resume one, the way the **+** form does. To let them, add:

```markdown
## Starting sessions

To start a Claude Code session in a Terminal tab, optionally in one of the project's roles, run `curl -s -X POST -H 'X-Session-Board: agent' -H 'X-Session-Board-From: <your session id>' -H 'content-type: application/json' -d '{"cwd": "<absolute directory>", "role": "<role>"}' http://127.0.0.1:7377/api/sessions/new`. `GET http://127.0.0.1:7377/api/roles?cwd=<directory>` lists the roles a project offers. To resume a closed session, send `{"resume": "<session id>"}` in place of `cwd` and `role`.
```

The board also draws Mermaid diagrams, so an instruction to prefer Mermaid over ASCII art for flow charts and diagrams works well with it too.

## Operate

| Task | Command |
| --- | --- |
| Check health | `curl -s http://127.0.0.1:7377/healthz` |
| Restart by hand | `launchctl kickstart -k gui/$(id -u)/local.session-board` |
| Check agent state | `launchctl print gui/$(id -u)/local.session-board` |
| Read logs | `~/Library/Logs/session-board/server.log` and `watchdog.log` |
| Run without launchd | `bun server.ts` (stop the agent first, or set another port) |
| Uninstall | `./install.sh --uninstall` (also removes the status line, if it is this project's, and this project's hooks) |

## Design

The code is built against the design in [`design/`](design/README.md): one file per concept, each with its acceptance criteria, and a coordination map showing how they connect. Change the design first, then the code, in the same commit.

## Limitations

These are the edges of what it does today, not decisions to leave them there. claude-dash is open source under the Apache License 2.0, so if one of these gets in your way, a pull request is welcome. Supporting iTerm2 and tmux sessions, for example, would make the board useful to a lot more people. Start with the concept in [`design/`](design/README.md) that the change touches, as described under [Design](#design).

- "Waiting on you" is partly a guess. A question with options and most dialogs are reported by Claude Code itself, but for an idle session it means the last paragraph of the last reply contains a question or one of a short list of English request phrases. A reply that asks for something in other words shows as idle.
- Replies, answers, marking and closing work only for sessions running in macOS Terminal. Sessions in iTerm2, tmux or an editor's terminal are shown, but the board refuses to send to them and says so.
- A reply is added to anything already typed, but not sent, in that tab's input box.
- A reply starting with `/` or `!` runs as a slash command or shell command, the same as typing it.
- The last prompt shown is the first 200 or so characters, because that is all Claude Code records for it.
- The usage meters are only as fresh as the last running session's status line, and show the five-hour and weekly limits only, not per-model limits or usage-credit spend.
- The server reads each transcript in full and caches it until the file changes, so very long sessions slow the first load.
- The install only works on macOS, because it uses launchd. The server itself runs anywhere Bun does.

## License

Copyright 2026 Daniel Bryar. Licensed under the [Apache License, Version 2.0](LICENSE).
