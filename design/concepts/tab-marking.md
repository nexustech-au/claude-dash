# Concept: Tab marking

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Match a card to its Terminal tab at a glance. A session's title on the board often no longer says what the session is doing now, and the tab shows the same title, so the title alone does not tell you which tab to switch to. Each live session gets a coloured marker, shown on its card and at the start of its tab's title.

## Boundaries

**Owns:**

- The marker palette.
- Keeping each live session's marker and name at the start of its tab's title.
- Publishing the marker with the session's data.

**Does not own:**

- Which marker and name each session has, owned by [Agent names](agent-names.md).
- How the card shows the marker, owned by [Dashboard UI](dashboard-ui.md) and [Session view](session-view.md).
- Which sessions are live and which process each one is, owned by [Session discovery](session-discovery.md).
- The rest of the tab's title. Claude Code writes it (a status glyph and the session's title), and this concept only puts the marker in front of it.
- Turning marking on or off, owned by [Configuration](configuration.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [Session discovery](session-discovery.md) | Reads the live sessions and their pids every 5 seconds | `implemented` |
| macOS Terminal (external) | `osascript terminal.applescript titles` reads every tab's tty and custom title; `settitles` writes the titles that lack their marker, in one call | `implemented` |
| [HTTP API](http-api.md) | Each live session in `/api/sessions` carries its `mark` | `implemented` |
| [Configuration](configuration.md) | `SESSION_BOARD_TAB_MARKS=off` turns marking off | `implemented` |

## Design decisions

- **A marker in the title, because a Terminal tab has no colour of its own.** The tab bar shows only text. An emoji dot is text that carries a colour, so it is the only way to put colour in the tab bar. A tinted tab background was considered and not chosen: it shows only on the tab already selected, which does not help find the tab.
- **The card shows the same emoji, and its left edge takes the emoji's colour.** The edge colour is an approximation of how the emoji is drawn; the emoji itself is the exact match.
- **The board puts the marker back; it cannot stop it being removed.** Terminal stores the title Claude Code sets in the same custom-title slot that scripting writes, so each title Claude Code sets replaces the marker. Measured 01-12-2026 on 2.1.333: Claude Code sets the title when a turn starts (`◑ <title>`) and when it ends (`✳ <title>`). In a short turn it sets nothing in between, but in a long one it alternates the glyph between `◐` and `◑` every 4 to 5 seconds, and each change removes the marker. Sampled every half second for 10 seconds, a working session's tab showed its marker in 2 of 20 samples. An idle or waiting session's title does not change, so its marker stays. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` would stop Claude Code writing the title, but it only applies to a session started with it, and the status glyph in the tab would be lost.
- **Marking runs on the server's own 5-second timer**, not on page requests, so tabs stay marked with the page closed and several open pages do not multiply the work. One `osascript` call reads every tab, and at most one more writes the titles that changed.
- **Only tabs of live sessions are touched.** A tab whose tty is not a live session's is never written.
- **Markers are unique among live sessions and stable for a session's life.** Which one a session gets is decided by [Agent names](agent-names.md).
- **Markers are saved on disk** with the session's name, so restarts do not reshuffle colours. A session not in the file whose tab already shows a free marker keeps it.
- **Eighteen markers.** Nine coloured circles, then nine coloured squares in the same order. A live session beyond eighteen gets no marker.

## Acceptance criteria

1. The palette is 🔴 🟠 🟡 🟢 🔵 🟣 🟤 ⚫ ⚪ then 🟥 🟧 🟨 🟩 🟦 🟪 🟫 ⬛ ⬜, in that order.
2. Given a live session with a Terminal tab and no marker, then it is given one as [Agent names](agent-names.md) criterion 3 says.
3. Given two live sessions, then they never hold the same marker.
4. Given a live session holds a marker, when its tab's title does not start with that marker and its name, then within 5 seconds the title is set as [Agent names](agent-names.md) criterion 7 says.
5. Given a tab's title already starts with its session's marker and name, then the title is not written.
6. Given a tab whose tty belongs to no live session, then its title is never written.
7. Given the server restarts, then each live session keeps its marker.
8. Given a session is no longer live, then its marker can be given to another ([Agent names](agent-names.md) criterion 3).
9. Each live session in `/api/sessions` has `mark`, its marker, once it has one. Closed sessions have none.
10. Given `SESSION_BOARD_TAB_MARKS=off`, then no tab title is read or written and no session has `mark`.
11. Given Terminal cannot be controlled, then no title is written, and cards still show markers and names.

## Known implementation gaps

- A working session's tab shows its marker only briefly, because Claude Code's spinner rewrites the title every 4 to 5 seconds and the marker is restored every 5. Idle and waiting tabs, the ones you switch to, keep it.
- No automated tests cover these criteria yet.
- A tab started outside Terminal (another terminal application, an IDE) has no Terminal tab to mark; its card shows no marker.
