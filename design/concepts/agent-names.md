# Concept: Agent names

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Give each open session a name you can say. Claude Code's own names are built from the folder ("project-9c") and are hard to remember, and a coloured marker is hard to put into words. A name that goes with the marker, such as 🟠 Ginny, lets you tell one agent to pass something to another.

## Boundaries

**Owns:**

- The name each marker comes with, and which name and marker each session has.
- The names file, `~/Library/Application Support/session-board/names.json`.
- Renaming, and the rules for a name.
- The form of a marked tab's title.

**Does not own:**

- The marker palette's purpose, and reading and writing tab titles, owned by [Tab marking](tab-marking.md).
- Showing the name and asking for a new one, owned by [Dashboard UI](dashboard-ui.md).
- Claude Code's own session name, which is left as it is.
- Passing a message from one agent to another, which Claude Code does.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [Tab marking](tab-marking.md) | Gives it each session's marker and tab title; is given the live sessions with a tab, and the marker each tab shows | `implemented` |
| [HTTP API](http-api.md) | `agent` on live sessions, `GET /api/agents`, `POST /api/sessions/<id>/name` | `implemented` |
| [Dashboard UI](dashboard-ui.md) | Shows the name; clicking it asks for a new one | `implemented` |
| Claude Code agents (external) | An agent told to follow the README's instruction reads `/api/agents` to find who a name is | `designed` |

## Design decisions

- **A name goes with a marker.** Each name suits its colour, so seeing the marker recalls the name and the other way round. The eighteen are chosen to sound different from each other when spoken. Circles have women's names and squares men's, so the name also gives the shape.
- **Circles and squares in turn, never the same colour twice running**, so sessions started together are easy to tell apart. The turn is only an order of preference: it gives way to keeping a recently closed session's marker free.
- **Kept by session id, on disk.** A resumed session has the same id, so it comes back with the same marker and name. The file is not in `~/Library/Caches`, because a name you chose cannot be made again.
- **A new session takes the marker unused for longest.** If it took the first free one, a session closed a moment ago would often find its marker gone when resumed.
- **A name you chose stays with the session**, even if its marker has to change. A name that came with a marker changes with it, so the two never disagree.
- **Claude Code's own name is not changed.** Doing so would mean typing `/rename` into the session. `GET /api/agents` maps one name to the other instead.
- **Names are unique among open sessions**, ignoring case, or "tell Ginny" could mean two of them.

## Acceptance criteria

1. The names, in the order they are given out, are 🔴 Ruby, 🟦 Blake, 🟠 Ginny, 🟪 Percy, 🟡 Goldie, 🟫 Bruno, 🟢 Fern, ⬛ Jett, 🔵 Skye, ⬜ Garry, 🟣 Violet, 🟥 Marty, 🟤 Hazel, 🟧 Rusty, ⚫ Raven, 🟨 Sonny, ⚪ Pearl, 🟩 Basil: circles and squares in turn, women's names for circles and men's for squares.
1a. Given a saved name you did not choose is no longer its marker's name in this list, then the session takes the marker's name when it is next live.
2. Given a live session with a Terminal tab, then it has a marker and a name, saved by session id. Given the server or the session is restarted, then both are the same as before.
3. Given a new session, then it takes a marker no live session holds: the first in the order above that no saved session has, or else the one whose session was seen longest ago. Given its tab already shows a marker nobody holds, then it takes that one.
4. Given a session returns and a live session holds its marker, then it takes another marker. Its name changes to the new marker's unless you chose it. Given a live session already has the name you chose, then it takes its marker's name.
5. Given the marker's name is in use by another live session, then the name is followed by a number ("Ginny 2").
6. Given a rename to 1 to 24 letters, numbers, spaces, hyphens, apostrophes or full stops, starting with a letter or number, then the name is changed and saved. Given an empty name, then the marker's own name returns. Given any other text, then it is refused with 400; given a name another live session has, ignoring case, with 409.
7. A marked tab's title is the marker, a space, the name, then, for a session with a role, ` · `, the project, a space and the role, then a space and the title Claude Code set (`🟠 Ginny · bookkee.dev lead Fix the invoice export`). After a rename the old name is replaced, not added to. A name in a title the board has not marked is left alone.
7a. A session with a role takes its name and marker from its role, as [Project roles](project-roles.md) criteria 3 to 5 say, in place of criterion 2's choice. Renaming it renames the role. Uniqueness among open sessions still holds: a role's name already held by another open session is not given to a second.
8. Given the names file is changed by something else, then it is read again. Given it cannot be parsed, then it is moved aside to `names.json.unreadable` and not written over.
9. At most 500 sessions are kept, dropping closed ones seen longest ago.

## Known implementation gaps

- A session with no Terminal tab, or beyond the eighteenth, has no marker and so no name. Its card shows Claude Code's name.
- With tab marking off, sessions have no names.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
