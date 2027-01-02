# Concept: Project roles

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Give the jobs on a project names that last. Agent names come from a pool that goes with the markers: they belong to a session, change when it is replaced, and the same name means different agents on different machines. A role (the lead on bookkee.dev, the maintainer of the Peppol library) is what stays, so a session can fill a role, and the role keeps its name and marker whoever fills it. Requested in [issue #40](https://github.com/nexustech-au/claude-dash/issues/40).

## Boundaries

**Owns:**

- What a session's role is, and which project it is on.
- Which roles a project offers: its own agents and the agents of the configured role plugins.
- The name and marker a role keeps on this machine, and the names a project sets for its roles in `.claude/roles.json`.

**Does not own:**

- The role files themselves, written by you or by an agent in the project's repository, or shipped in a Claude Code plugin ([decision on issue #40](https://github.com/nexustech-au/claude-dash/issues/40#issuecomment-8307734551)). The board reads them and never writes them.
- Running a session as a role, which Claude Code does with `--agent`.
- The name and marker pool, uniqueness and renaming, owned by [Agent names](agent-names.md). Roles add a rule to it: a session in a role takes the role's name and marker.
- Reading the transcript, owned by [Transcript digest](transcript-digest.md), which reports the session's `agentSetting`.
- Starting and resuming sessions, owned by [Session starting](session-starting.md), which passes `--agent` when a role is chosen or was held.
- Showing the role, owned by [Dashboard UI](dashboard-ui.md) and [Tab marking](tab-marking.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [Transcript digest](transcript-digest.md) | Receives the session's latest `agentSetting` | `implemented` |
| [Agent names](agent-names.md) | Gives it each live session's project and role; it gives the session the role's name and marker, and saves a rename against the role | `implemented` |
| [Session starting](session-starting.md) | Lists the roles a directory's project offers; gives the `--agent` value for a role, and for a session being resumed | `implemented` |
| [HTTP API](http-api.md) | Adds `project` and `role` to live sessions and to `/api/agents`; serves the roles a directory offers | `implemented` |
| [Configuration](configuration.md) | Reads `ROLE_PLUGINS`, the plugins whose agents are role templates | `implemented` |
| Claude Code plugins and project agents (external) | Reads `~/.claude/plugins/installed_plugins.json`, each role plugin's `agents/*.md`, and the project's `.claude/agents/*.md` and `.claude/roles.json` | `implemented` |

## How Claude Code records a role

Measured on 02-01-2027 on Claude Code 2.1.358, with a throwaway project holding `.claude/agents/lead.md`:

- `claude --agent lead` runs the whole session as that agent: its system prompt and its model (the session ran on the agent's Haiku).
- **The transcript says so.** It holds an `agent-setting` record, `{"type": "agent-setting", "agentSetting": "lead"}`, written at the start and again with every turn. The registry entry (`~/.claude/sessions/<pid>.json`) has no such field; the process's command line shows `--agent lead`.
- **A plugin's agent is named `<plugin>:<agent>`.** `--agent project-management:scope-compliance` was recorded as exactly that.
- **`claude --resume <id>` does not keep the agent.** Resumed without `--agent`, the session wrote no more `agent-setting` records and ran on the default model. A session resumed into its role needs `--agent` again.

## Design decisions

- **A role is the agent a session runs as.** Claude Code already has the whole mechanism: a role file is an agent file, holding the charter, responsibilities, model and tools, and `--agent` runs a session as it. The board adds no second notion of role. The role's name is the agent's name with any `<plugin>:` removed, so a plugin's `roles:lead` and a project's own `lead` are the same role, the project's file taking precedence when both exist (as Claude Code's own precedence has it).
- **Read from the transcript, not from how the session was started.** The `agent-setting` record is there whoever started the session, from the board, a terminal or another tool, so a role is seen for every session. The latest record counts, since a session could change agent.
- **The project is the repository's main working tree.** A git worktree of bookkee.dev is still bookkee.dev, so its roles are that project's roles. The project is the name of the directory holding the repository's main working tree (found from git's common directory), or the session's own directory name outside git. It is found once per directory and cached.
- **A role keeps its name and marker on this machine, without any set-up.** The first session seen in a role on a project takes a name and marker from the pool as now, and that pair is saved against the project and role. Every later session in that role takes the same pair. Renaming a session in a role renames the role. So after one day of use, the bookkee.dev lead is always the same name here.
- **A project can set its roles' names for every machine.** `.claude/roles.json` in the main working tree, `{"roles": {"lead": {"name": "Ginny", "mark": "🟠"}}}`, comes with the repository, so the role has the same name and marker at home and at work. It wins over the name saved on this machine. The board reads it and never writes it: writing into a repository would leave an uncommitted file in agents' working trees.
- **Names stay unique among open sessions.** Two projects could give their leads the same name, as Violet is two agents now. When a role's name is already held by another open session, the later session keeps a pool name and its card says whose name it would have had. Projects disambiguate in the display instead: the card and tab title carry the project and role.
- **Marker and name first, then project and role.** On the card and in the tab title the order is marker, name, then project and role, then the title. Roles add to the display; they do not reorder anything else.
- **Role templates come from plugins named in `.env`.** `ROLE_PLUGINS` lists the plugins whose agents are role templates (by plugin name, as `installed_plugins.json` keys them before the `@`). A directory's project offers those agents and its own `.claude/agents/*.md`. Other plugins' agents are not offered as roles, though a session run as one still shows it as its role.

## Acceptance criteria

1. Given a session's transcript holds `agent-setting` records, then the session's `role` is the latest record's `agentSetting` with anything up to and including its last `:` removed, and its `agent` is the value as recorded. Given no such record, then it has no role.
2. A live session's `project` is the name of the directory holding its repository's main working tree: the parent of git's common directory for the session's `cwd`. Given `cwd` is not in a git repository, then `project` is the name of `cwd` itself. Given `cwd` is a worktree of a repository, then `project` is the repository's main working tree's name, the same as for a session in the main working tree.
3. Given a live session with a role, when it is seen for the first time, then it takes the name and marker given for that role in the project's `.claude/roles.json`; failing that, the name and marker saved on this machine for that project and role; failing that, a name and marker from the pool as [Agent names](agent-names.md) gives them, which are then saved for the project and role.
4. Given the role's name is held by another open session, then the session takes a pool name and marker instead, and carries `roleNameTaken` naming the session that holds it.
5. Given a session with a role is renamed, then the new name is saved for its project and role, and later sessions in that role take it (criterion 3). Given the project's `.claude/roles.json` names that role, then the file still wins for later sessions, and the rename holds for this session only.
6. `.claude/roles.json` is read only. A file that is not JSON, or whose entries lack a string `name`, or give a marker not in the palette, is ignored entry by entry, never written over.
7. Given a directory, the roles its project offers are: each `<main working tree>/.claude/agents/<name>.md`, as role `<name>` with agent value `<name>`; and each `agents/<name>.md` in the install path of a plugin listed in `ROLE_PLUGINS`, as role `<name>` with agent value `<plugin>:<name>`. A project's own file replaces a plugin's of the same role name. Each carries its frontmatter `description`, when it has one.
8. Given `ROLE_PLUGINS` is unset or names plugins that are not installed, then only the project's own agents are offered, and nothing fails.
9. An agent value passed to Claude Code is one the project offers (criterion 7), or the value a session's transcript recorded (criterion 1), and matches `^[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+)?$`.

## Known implementation gaps

- The name saved on this machine for a role does not travel. Only `.claude/roles.json` does.
- A session's role shows only once its transcript exists, which is after its first prompt: Claude Code writes nothing before then.
- The projects view that lists who fills each role is [issue #41](https://github.com/nexustech-au/claude-dash/issues/41).

## Checks

On 02-01-2027, with a throwaway git repository holding `.claude/agents/lead.md`: `GET /api/roles` offered `lead` with its description; a session started from the board with `role: lead` ran `claude --agent lead`, and after its first prompt carried `project: roles, role: lead`, with the tab titled `🟩 Basil · roles lead ✳ lead` and the pair saved for `roles/lead`. Renaming it to Lennie saved the new name; closed, a new session in the role came up as 🟩 Lennie. With `.claude/roles.json` naming Rex 🟫, resuming that session ran `claude --resume <id> --agent lead` and came up as 🟫 Rex. With the file naming Ginny 🟠, held by another open session, Ginny kept both and the session carried `roleNameTaken: Ginny`, shown on the phone as `roles · lead *`. A role the project does not offer was refused with 400.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
