# Concept: Projects view

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Show the board by project: each project, its roles, who fills each one now, the roles nobody fills with a way to start a session in them, and what the project's sessions have cost. The board today is by state (waiting, working, idle), which answers "what needs me?". This answers "who is doing what, where?", which names alone cannot, since a name means different agents on different machines. Requested in [issue #41](https://github.com/nexustech-au/claude-dash/issues/41), building on [Project roles](project-roles.md).

## Boundaries

**Owns:**

- Which projects are listed, and what each one shows.
- A project's cost over the board's window, summed from its sessions.
- The projects view in the page, and `GET /api/projects`.

**Does not own:**

- Roles, projects and role names, owned by [Project roles](project-roles.md).
- Each session's cost, owned by the transcript digest and status-line cost as today.
- Starting a session, owned by [Session starting](session-starting.md): the view's start button sends the same request as the + form.
- Budgets and warnings: later work, in the issue's "Later" section.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [Project roles](project-roles.md) | Each session's project and role; the roles each project offers; each role's name and marker | `designed` |
| [HTTP API](http-api.md) | Serves `GET /api/projects` | `designed` |
| [Session starting](session-starting.md) | The start button for a vacant role sends `{"cwd": <project root>, "role": <agent>}` | `designed` |
| [Dashboard UI](dashboard-ui.md) | A "projects" switch shows the view in place of the columns | `designed` |

## Design decisions

- **A project is listed when it has something to show.** A project with a live session, a session closed within the board's window (`SESSION_BOARD_RECENT_DAYS`, 7 days by default), or roles of its own (`.claude/agents/`) among the projects seen in that window. Projects are not searched for on disk: the board knows the directories its sessions ran in and nothing else.
- **Vacant roles are the ones the project offers that no live session holds.** A role plugin's templates ([`ROLE_PLUGINS`](configuration.md)) are offered to every project, so listing them as vacant everywhere would bury the roles a project really has. A project's template roles are shown only once a session has held them there, or the project names them in `.claude/roles.json`; its own `.claude/agents/` roles always are.
- **Sessions without a role are counted, not listed.** The row says "and 3 other sessions", and clicking it filters the board to that project. The columns stay the place to act on sessions.
- **Cost is over the board's window, and says so.** The board reads the transcripts of live and recently closed sessions only, so the sum is "last 7 days" (or the configured window), not the project's lifetime. A lifetime figure would mean reading every transcript the project ever had; that belongs with budgets.
- **Marker and name first, as everywhere.** A filled role reads `🟠 Ginny · lead · working`, with the state's colour from the columns.

## Acceptance criteria

1. `GET /api/projects` returns `{"projects": [...]}`, one entry per project listed by the first design decision, each with `project`, `root`, `roles`, `otherSessions` (the live sessions without a role), `costUsd` (the sum of its live and recently closed sessions' costs, omitted when none is known) and `windowDays`.
2. Each role entry has `role`, `agent`, `description` when the agent file has one, `source` (`project` or `plugin`), the role's `name` and `mark` as [Project roles](project-roles.md) criterion 3 gives them when known, and `holders`: the live sessions in that role, each with `sessionId`, `mark`, `agent` (the name) and `attention`.
3. A role with no holders is vacant. Roles of `source: plugin` are included only when a session has held them in this project within the window or `.claude/roles.json` names them.
4. Projects are ordered with those needing you first (any holder or other session waiting on you), then by the most recent activity. Roles within a project are in name order, the lead-like roles not treated specially.
5. Given the "projects" switch is on, then the page shows one card per project in place of the columns: the project's name and cost with its window ("US$12.40, last 7 days"), each role as marker, name, role and state, or the role with a **Start** button when vacant, and the count of other sessions.
6. **Start** on a vacant role sends `POST /api/sessions/new` with the project's root and the role's agent, in the default permission mode, and says what it opened as the + form does.
7. Clicking a holder opens that session's view (⤢); clicking the other-sessions count turns the switch off and filters the board to the project.
8. The switch is remembered in the browser, as the formatted-replies setting is.

## Known implementation gaps

- Not built. Every interaction is `designed`.
- Questions for the owner before building:
  1. Should the view be a switch on the board (as designed) or a separate page (`/projects`)?
  2. Should a project with no sessions in the window but with roles of its own still appear, for example after a week away?
  3. Is the window's cost enough for now, with lifetime cost left to budgets?

## Change history

Recorded in [`../changelog.md`](../changelog.md).
