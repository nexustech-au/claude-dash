# Design index: `claude-dash`

This folder is the design that the code is built against. Code is generated from the design, not the other way round: AI-generated code is not deterministic, so the design has to be, or there is nothing stable for tests, reviews or the next regeneration to check against.

## Working with this folder

1. **Name the concepts a change touches** before writing code. A concept not in the table below is a new concept.
2. **Update the design first.** Change the concept file's boundaries, interactions and acceptance criteria. New concepts start from [`templates/concept.md`](templates/concept.md). Any new or changed interaction also goes in the coordination map below. Record the change in [`changelog.md`](changelog.md).
3. **Build against the updated design.** If an interaction isn't fully built, mark it `designed` or `partial` and list it under the concept's "Known implementation gaps". Never leave something marked `implemented` that isn't.
4. **Tests come from acceptance criteria.** Unit tests from one concept's criteria, integration tests from the edges in the coordination map. When fixing a defect, correct the criterion first, add the regression test, then fix the code.
5. **Design and code land in the same commit.**

## Concepts

| Concept | File | One-line purpose |
| --- | --- | --- |
| Session discovery | [`concepts/session-discovery.md`](concepts/session-discovery.md) | Finds the open sessions and the recently closed ones, and the transcript for each |
| Transcript digest | [`concepts/transcript-digest.md`](concepts/transcript-digest.md) | Reduces a session transcript to what a card needs: title, summary, last prompt, tickets, cost |
| Attention classification | [`concepts/attention-classification.md`](concepts/attention-classification.md) | Decides whether a session is waiting on you, working, idle or closed |
| Configuration | [`concepts/configuration.md`](concepts/configuration.md) | Local settings in `.env`, kept out of the repository |
| HTTP API | [`concepts/http-api.md`](concepts/http-api.md) | The localhost server: dashboard page, session data and health |
| Dashboard UI | [`concepts/dashboard-ui.md`](concepts/dashboard-ui.md) | The page that groups, filters and refreshes session cards, and composes replies |
| Session view | [`concepts/session-view.md`](concepts/session-view.md) | Opens one card as a modal or full-screen view with the whole last reply, the conversation before it, and a larger reply box |
| Conversation history | [`concepts/conversation-history.md`](concepts/conversation-history.md) | Reads a session's earlier prompts and replies from its transcript, a page at a time, in either direction |
| Prompt delivery | [`concepts/prompt-delivery.md`](concepts/prompt-delivery.md) | Types a reply into a waiting session's Terminal tab, as if you had typed it |
| Question answering | [`concepts/question-answering.md`](concepts/question-answering.md) | Shows a question Claude asked with options, read from the terminal screen, and answers it by pressing keys |
| Permission answering | [`concepts/permission-answering.md`](concepts/permission-answering.md) | Shows permission prompts and MCP servers' input requests, caught by Claude Code's hooks, and answers them from the card |
| Session closing | [`concepts/session-closing.md`](concepts/session-closing.md) | Stops a session's process and closes its Terminal window, leaving it resumable |
| Session starting | [`concepts/session-starting.md`](concepts/session-starting.md) | Starts a new session, or resumes a closed one, in a new Terminal tab and a chosen permission mode |
| Service supervision | [`concepts/service-supervision.md`](concepts/service-supervision.md) | Runs the server as a per-user LaunchAgent that restarts on exit |
| Reply attachments | [`concepts/reply-attachments.md`](concepts/reply-attachments.md) | An image or PDF from the reply box, saved on the Mac, whose path goes into the reply for Claude to read |
| Projects view | [`concepts/projects-view.md`](concepts/projects-view.md) | Designed, not built: each project, who fills its roles, vacant roles to start, and its cost |
| Project roles | [`concepts/project-roles.md`](concepts/project-roles.md) | The jobs on a project, filled by sessions run as Claude Code agents; a role keeps its name and marker whoever fills it |
| Agent names | [`concepts/agent-names.md`](concepts/agent-names.md) | Gives each session a name that goes with its marker, kept on disk, which you can change |
| Tab marking | [`concepts/tab-marking.md`](concepts/tab-marking.md) | Gives each live session a coloured marker, shown on its card and at the start of its Terminal tab's title |
| Usage limits | [`concepts/usage-limits.md`](concepts/usage-limits.md) | Captures the plan's five-hour and weekly usage from Claude Code's status line, for a meter in the header |
| Watchdog | [`concepts/watchdog.md`](concepts/watchdog.md) | Restarts the server when it hangs or when its code or settings change |

## Coordination map

```mermaid
flowchart LR
    cc["Claude Code<br/>~/.claude/sessions, ~/.claude/projects<br/>(external, read only)"]
    launchd["macOS launchd<br/>(external)"]

    config["Configuration"]
    discovery["Session discovery"]
    digest["Transcript digest"]
    attention["Attention classification"]
    api["HTTP API"]
    ui["Dashboard UI"]
    view["Session view"]
    history["Conversation history"]
    supervision["Service supervision"]
    watchdog["Watchdog"]
    usage["Usage limits"]
    marking["Tab marking"]
    naming["Agent names"]
    roles["Project roles"]
    attach["Reply attachments"]
    projects["Projects view"]
    delivery["Prompt delivery"]
    closing["Session closing"]
    answering["Question answering"]
    starting["Session starting"]
    permission["Permission answering"]
    sysevents["macOS System Events<br/>(external)"]
    terminal["macOS Terminal<br/>(external)"]

    discovery -.->|"reads registry and transcripts, checks each pid is a claude process"| cc
    delivery -->|"resolves a session id to its live entry"| discovery
    closing -->|"resolves a session id to its live entry"| discovery
    digest -.->|"reads transcript lines"| cc
    discovery -->|"asks for a digest per transcript"| digest
    discovery -->|"passes status and digest"| attention
    config -->|"ticket prefixes"| digest
    config -->|"closed-list window"| discovery
    config -->|"port"| api
    config -->|"port"| watchdog
    api -->|"calls on each /api/sessions request"| discovery
    ui -->|"polls /api/sessions every 5 s"| api
    ui -->|"POST /api/sessions/&lt;id&gt;/prompt"| api
    ui -->|"opens for a card; current session on each refresh; lends composer and question form"| view
    view -->|"POST prompt and answer, through the borrowed composer and form"| api
    view -->|"GET /api/sessions/&lt;id&gt;/history: newest, older and newer pages"| api
    api -->|"session id, direction and cursor"| history
    history -->|"transcript path of a live or closed session"| discovery
    history -.->|"reads byte ranges of a transcript, backwards or forwards"| cc
    api -->|"session id and text"| delivery
    ui -->|"POST /api/sessions/&lt;id&gt;/close"| api
    api -->|"session id and confirmation"| closing
    closing -->|"is it idle?"| attention
    ui -->|"POST /api/sessions/&lt;id&gt;/answer"| api
    api -->|"menus for waiting sessions; one page's answer"| answering
    answering -.->|"reads status and waitingFor"| cc
    answering -.->|"osascript: read screen, send keys"| terminal
    ui -->|"POST /api/sessions/&lt;id&gt;/permission and /input"| api
    api -->|"open requests for live sessions; one answer"| permission
    permission -->|"resolves a session id to its live entry"| discovery
    attention -->|"has it an open request?"| permission
    cc -.->|"runs dialog-hook.ts for PermissionRequest and Elicitation"| permission
    supervision -.->|"registers the hooks in ~/.claude/settings.json"| cc
    ui -->|"POST /api/sessions/new"| api
    api -->|"directory or session to resume, and permission mode"| starting
    config -->|"default permission mode"| starting
    starting -->|"is it closed? its transcript directory; live sessions' ttys"| discovery
    starting -.->|"Cmd-T, unless macOS merges windows into tabs"| sysevents
    starting -.->|"osascript: raise the window holding a live session, then do script cd and claude in the new tab, or a new window"| terminal
    closing -.->|"SIGTERM, then SIGKILL, to claude's process group"| cc
    closing -.->|"osascript: close the tab"| terminal
    delivery -.->|"reads pid and status"| cc
    delivery -.->|"osascript: do script in the tab with the session's tty"| terminal
    marking -->|"live sessions and pids, every 5 s"| discovery
    marking -.->|"osascript: read tab titles, put the marker back"| terminal
    marking -->|"live sessions with a tab; gets marker, name and title"| naming
    api -->|"marker, name, rename, who is who"| naming
    digest -->|"agentSetting"| roles
    roles -->|"project and role of each live session; role name and marker"| naming
    starting -->|"roles a directory offers; --agent for a role or a resumed role"| roles
    api -->|"project and role per session; GET /api/roles"| roles
    config -->|"ROLE_PLUGINS"| roles
    api -->|"POST /api/sessions/&lt;id&gt;/attach"| attach
    ui -->|"uploads a file, puts its path in the reply"| attach
    projects -.->|"project, role and holders (designed)"| roles
    api -.->|"GET /api/projects (designed)"| projects
    roles -.->|"reads installed_plugins.json, role plugins' agents, .claude/agents and .claude/roles.json"| cc
    config -->|"marking on or off"| marking
    supervision -.->|"installs agents into"| launchd
    launchd -.->|"starts and restarts"| api
    launchd -.->|"runs every 30 s and on file change"| watchdog
    watchdog -->|"reads /healthz, compares code hash"| api
    cc -.->|"runs statusline.ts with rate_limits on stdin"| usage
    api -->|"reads the usage snapshot"| usage
    supervision -.->|"registers statusLine in ~/.claude/settings.json"| cc
    watchdog -.->|"launchctl kickstart -k"| launchd
```

Dotted edges cross the boundary of this repository.

## Concepts owned elsewhere, referenced here

| Concept | Owner | Why this project depends on it |
| --- | --- | --- |
| Session registry (`~/.claude/sessions/<pid>.json`) | Claude Code (internal, undocumented) | The only source of which sessions are running and whether each is idle or busy |
| Status-line input (`rate_limits`) and the `statusLine` setting | Claude Code (`statusLine` is a documented setting; the `rate_limits` field names are not stable) | The only local source of the plan's five-hour and weekly usage |
| Session transcripts (`~/.claude/projects/*/<session id>.jsonl`) | Claude Code (internal, undocumented) | The source of titles, away summaries, prompts and cost |
| LaunchAgents | macOS launchd | Starts, restarts and schedules the two processes |
| Terminal scripting | macOS Terminal | Typing a prompt into a session's tab, reading it and pressing keys to answer a question, and starting a session in a new tab; needs your permission for the server to control Terminal |
| Hooks (`PermissionRequest`, `Elicitation`) and their input and output | Claude Code (documented settings; the input's fields seen in 2.1.358) | The only structured source of an open permission prompt or input request, and a way to answer one without key presses |
| Key presses | macOS System Events | Pressing Cmd-T to open a new Terminal tab when macOS does not already open windows as tabs; needs Accessibility permission for the server |

Both Claude Code sources are internal state, not a published interface. The design was written against Claude Code 2.1.325.

Where a version has been observed to differ, the concept records it rather than the design assuming one version. Measured 16-11-2026 against both versions installed that day:

| Observation | Versions | Concept | Effect |
| --- | --- | --- | --- |
| `cost-state` records absent | 2.1.220 | [Transcript digest](concepts/transcript-digest.md) | No cost is shown on any card |
| `cost-state` records present, carrying `totalCostUSD` and a `modelUsage` breakdown | 2.1.325 | [Transcript digest](concepts/transcript-digest.md) | Cost is shown; a recorded zero shows as `US$0.00`, an absent record shows nothing |
| Registry `status` can be `shell`, not just `idle` or `busy`: idle, with a background bash task still running | 2.1.220, 2.1.331 | [Attention classification](concepts/attention-classification.md), [Prompt delivery](concepts/prompt-delivery.md) | Labelled idle and replied to as idle; the card says a background task is running |
| The process name is rewritten: a background job reports `claude bg-spare`, and `ps -o ucomm=` reports the version string | 2.1.220, 2.1.325 | [Session discovery](concepts/session-discovery.md) | Session identity is checked against `procStart`, never the process name |
| One transcript can hold records from several versions when a session is resumed across an upgrade | 2.1.220 + 2.1.325 | [Transcript digest](concepts/transcript-digest.md) | A record's presence is a property of the record, not of the installed version |
| The question menu is redrawn: an `Ask` tab bar instead of `☐`/`☒`, a two-space indent, "Type something else", no "Chat about this", a `↑/↓ to navigate` footer, and a review of `Header:  answer` lines | up to 2.1.337; 2.1.339 and later (seen on 2.1.345) | [Question answering](concepts/question-answering.md) | Both layouts are read |
| A named session draws its name in a rule under the question menu | 2.1.337 | [Question answering](concepts/question-answering.md) | The rule is skipped |
| A permission prompt sets `waitingFor: "permission prompt"`, not `input needed` | 2.1.327 (`input needed`); 2.1.358 | [Permission answering](concepts/permission-answering.md) | Answered through the `PermissionRequest` hook, which does not depend on `waitingFor` |
| A session at a start-up prompt (folder trust, a project's MCP servers) has a `<pid>.<hash>.key` and no `<pid>.json` | 2.1.358 | [Session discovery](concepts/session-discovery.md) | Listed in `starting` |

### Supported Claude Code versions

Sessions live for weeks and Claude Code updates itself, so the board always has sessions on many versions at once: on 11-12-2026, ten live sessions ran nine versions from 2.1.220 to 2.1.340, with 2.1.345 installed. The board supports a range, not the latest version.

| Bound | Version | Meaning |
| --- | --- | --- |
| Oldest | 2.1.220 | The oldest version the board has been checked on (16-11-2026): discovery, status, titles and replies. Cost and question answering need later versions (table above). |
| Questions from | 2.1.327 | The first version whose registry says a session is waiting on a question. Checked end to end on 11-12-2026: two questions, a multi-select and the review, answered through the board. |
| Newest checked | 2.1.345 | The newest version the board has been checked on. |

These live in `SUPPORTED` in `server.ts`, and `/api/sessions` gives each live session its `version` and, outside the range, `support: "older"` or `"newer"`.

- **The range is kept, not chased.** A change for a new version must keep every earlier version in the range working. Screens captured from each version stay in `test/screens/` with the version they came from, and a test fails unless both the questions-from version and the newest-checked version have screens.
- **A newer version is read, not refused.** Claude Code updates without asking, so a version past the newest checked is read as the newest layout the board knows. Its card shows its version with a warning, and a question the board cannot read says to answer it in the terminal rather than showing an empty card.
- **Raising the newest checked version** needs screens captured from that version (a throwaway session asking a question with two questions, one of them multi-select), added to the tests, and the parts above checked through the board. Then `SUPPORTED.tested` moves and the changelog records it.
- **Raising the oldest or questions-from version** is a decision, recorded in the changelog with the reason, and its screens may then be deleted. It is never a side effect of supporting a newer version.
