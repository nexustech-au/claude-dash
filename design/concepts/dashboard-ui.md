# Concept: Dashboard UI

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Show every session on one page, ordered by what needs you, so you can find the tab that wants an answer and close the ones that don't.

## Boundaries

**Owns:**

- `index.html`: layout, columns, filtering, refresh, view state, the copy-resume action, the reply composer, the close button, the open button that shows a card in the [Session view](session-view.md), the new-session form, and the usage meter in the header.
- How times and dates are displayed.

**Does not own:**

- The data or the attention labels, which arrive from [HTTP API](http-api.md).
- The full-screen view of one session, owned by [Session view](session-view.md). Dashboard UI supplies its data, its Markdown renderer and the card's composer and question form.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Fetches `/api/sessions` on load and every 5 seconds | `implemented` |
| [Attention classification](attention-classification.md) | Uses the label to pick the card's column and colour | `implemented` |
| [HTTP API](http-api.md) | Posts a reply to `/api/sessions/<id>/prompt` | `implemented` |
| [HTTP API](http-api.md) | Posts a close to `/api/sessions/<id>/close` | `implemented` |
| [HTTP API](http-api.md) | Posts a directory to `/api/sessions/new` | `implemented` |
| [HTTP API](http-api.md) | Draws the `usage` field of `/api/sessions` as the header's usage meter ([Usage limits](usage-limits.md)) | `implemented` |
| [Session view](session-view.md) | Opens it for a card; passes it the current session on every refresh; lends it the card's composer and question form | `implemented` |

## Design decisions

- **One column per state, left to right in order of urgency**: waiting on you, working, idle. A session moving between states moves between columns, so a glance across the page shows what changed. Closed sessions get a fourth column only when asked for, so they don't crowd out open ones.
- **On a narrow screen, one column at a time, swiped left and right.** This uses CSS scroll snapping, so the browser handles the gesture and no gesture library is needed. A tab strip above the columns shows which column is in view and how many cards each holds.
- **Refreshing must not disturb what you're reading or writing.** Each session keeps one card element for its lifetime. The card's content is only re-rendered when it changes, and the reply composer sits outside that content, so it is never re-rendered at all. An expanded last reply stays expanded, and keeps its scroll position, when its card is replaced. Relative times ("last activity 12s ago", an away summary's age) are not content: they are filled in place on each refresh and are left out of the comparison, so an idle or waiting session, whose data does not change between polls, is never re-rendered. A change is also held back while you have text selected in the card, and applied on the first refresh after the selection is cleared, so a working session cannot pull text out from under a copy.
- **The card's left edge matches its Terminal tab.** The column's top border says what state a session is in, so the card's own edge is free to say which tab it is. A card whose session has a marker takes the marker's colour on its left edge and shows the marker before its name; a card with no marker (a closed session, or a session with no Terminal tab) keeps the column's colour.
- **The card leads with the session's title**: the one you gave it with `/rename`, otherwise Claude Code's own ([Transcript digest](transcript-digest.md)). The registry's session name is not part of the fallback, because the card already shows it beside the repository. It is the fastest answer to "what was this doing?". The away summary ("we were working on...") is a hint on the title, shown on hover, or on focus or tap where there is no pointer, so it is there when you want it without lengthening every card.
- **Last replies are Markdown, so render them as Markdown.** Claude Code writes its replies in Markdown, and shown as raw text in a fixed-width font they are hard to read. A header toggle switches every card between formatted and raw text, and the choice is remembered in the browser. The renderer is a small one inside the page rather than a library, which keeps the page free of external requests, and it escapes all reply text before adding formatting, so nothing in a reply can become live HTML.
- **The card is a summary; the whole session opens in its own view.** A card cuts the last reply to its final 3,000 characters to keep the board scannable. The full reply and a larger reply box are one click away in the [Session view](session-view.md), not added to the card.
- **Reply from the card.** A session waiting on you can be answered without finding its tab. The composer is part of the card's view state, so a half-written reply survives refreshes and the card changing columns.
- **Copy resume, not a resume button.** The command is what you need to paste.
- **Start a session from the header.** A "new session" button opens a directory box suggesting the working directories of live and closed sessions, most recent first. The last directory used is remembered in the browser, because the next session is usually in the same place.
- **Resume through the same form.** The form's "session" picker offers a new session or any recently closed one; each closed card's "resume" button opens the form with that session picked. One form means the permission mode is always in view before a session starts, whether new or resumed.
- **The permission mode is chosen on the form.** It starts at the server's configured default and then remembers your last choice in the browser.
- **A single static file** with inline styles and script, light and dark themes, and no external requests.
- **A tab icon drawn for the board, inline.** The icon is pixel art on a 32 by 32 grid, drawn with crisp edges: a light window with a dark outline, red, yellow and green controls as three touching blocks in its top-left corner with no title bar, and a terracotta asterisk filling the window, so the board's tab is told apart from other localhost tabs. It is an original drawing, not Anthropic's or Claude's logo, whose marks this repository has no licence to use. It is an SVG in a `data:` URL in the page, so it needs no server route and no request. The light window shows on light and dark tab bars alike.

## Acceptance criteria

1. Live sessions appear in three columns, left to right: "Waiting on you", "Working", "Idle". Each column heading shows its card count, cards within a column are sorted by last activity (most recent first), and an empty column stays in place with a note that it is empty.
2. Given a viewport wider than 720 px, then all columns are side by side and each column scrolls vertically on its own.
3. Given a viewport 720 px wide or narrower, then one column fills the width, swiping left or right moves to the neighbouring column and snaps to it, and a tab strip shows each column's name and count, highlights the column in view, and scrolls to a column when its tab is tapped.
4. Given "show recently closed" is ticked, then a fourth column, "Closed, resumable", appears to the right of "Idle" with the sessions from `closed`; unticked, it is not shown.
5. Each card shows, where present: tab marker ([Tab marking](tab-marking.md)), session name, repository, attention label, ticket keys, title (falling back to the first prompt, then "(untitled)"; shown on one line, at most 80 characters wide, and cut with an ellipsis by CSS when longer, so a first-prompt fallback cannot fill the card. The full text stays in the data and the filter searches it), last prompt, last activity, start time, pid, cost, and the last reply (collapsed by default, last 3,000 characters). A field absent from the data is omitted from the card rather than shown as a zero or an empty value, so a session with no cost recorded shows no cost. Given `costStale`, then the cost reads "at least US$…", with a hint that it is as of the session's last exit.
5a. Given a session has `mark`, then its card's left edge is the marker's colour and the marker is shown before the session name. Given it has none, then the left edge is the column's colour and no marker is shown.
6. Given a card's last reply is expanded, when the data refreshes, the filter changes or the card moves to another column, then it is still expanded and its scroll position is unchanged.
7. Given a card's content has not changed, when the data refreshes, then its content is not re-rendered, so text selected in it stays selected. A change in a relative time alone is not a content change: the time's text is updated in place and nothing else in the card is touched.
7a. Given text is selected in a card, when the data refreshes with changed content for that card, then the card is not re-rendered while the selection remains. On the first refresh after the selection is cleared, the card shows the current content.
8. The header shows counts of open sessions by label and the time of the last refresh. Its two checkboxes, "show recently closed" and "formatted replies", stay side by side: when the header wraps, both move to the next line together.
8a. Given `usage` has a window, then the header shows a meter for it, five-hour first and then seven-day, each labelled "5h" or "7d" with a bar filled to `percent` and the whole percentage as a number. Below 75 % the bar is the working colour, from 75 % it is amber (warning), and from 90 % it is red (critical). On a wide screen the reset time follows ("resets 15:10"). The colour is also given as text to screen readers ("warning", "critical").
8b. Hovering, focusing or tapping a meter shows when its window resets (`resetsAt` as a local time, with the date when it is not today) and how old the snapshot is ("as of 4 min ago").
8c. Given a window's `resetsAt` has passed, then its meter shows "reset" in place of the percentage, with an empty bar, until a newer snapshot arrives.
8d. Given the snapshot is more than 30 minutes old, then the meters are dimmed and the hint says no session has reported since.
8e. Given `usage` is null, then no meter is shown and the header takes no space for it.
8f. At 720 px and narrower, the meters stay in the header on one line, each as its label and percentage over a thin bar, without the reset time.
9. Typing in the filter box shows only cards whose name, repository, title, away summary, last prompt, tickets or first prompt contain the text, case-insensitively.
10. Clicking "copy resume" copies `claude --resume <session id>` to the clipboard.
11. The page refreshes data every 5 seconds without reloading; when the server is unreachable, the header says so.
12. Dates display as `DD-MM-YYYY HH:mm` in 24-hour time.
13. All session text is HTML-escaped before display.
14. A live card has a "reply" button, opening a text box with a "Send" button, exactly when its session's `canReply` is true; every other card, including closed ones, has none. The button follows `canReply` and not the column, so a session the server would refuse is never offered a composer.
14a. Given a live session whose registry status is `shell`, then its card says "background task running" beside its reply button. Given any other status that is neither `idle` nor `busy`, then its card shows that status, and its `waitingFor` when present (for example "waiting: input needed"), so a card with no reply button says why.
14b. Given a live session with a `menu`, then the card shows it under "Claude is asking": the question tabs with their answered state, then either the question (with "choose any" for multiple choice) and its options as radio buttons or checkboxes, each with its description, plus a "Type something" box for single choice when the menu has `freeText`; or, for the review screen, each question with its answer and a "Submit answers" button. Given an option has a `preview`, then it is shown under that option in a fixed-width box that keeps its lines and scrolls sideways rather than wrapping, labelled as the preview the terminal is showing. Given the menu has `typed` text, then the "Type something" box starts with it.
14c. Given an option is selected (or text typed and its choice selected), then the answer button is enabled; clicking it posts the answer with the question text and option labels it was made for. While sending, the controls are disabled; on success the card says what comes next and refreshes; on failure the reason is shown and the selections are kept.
14d. Given selections are made, when the data refreshes, then they are kept, including typed text and focus; given the menu on screen changes (another question or the review), then the form is rebuilt for it. Multiple-choice options already ticked in the terminal start ticked.
14e. Given a live session has a `version`, then its card's details show it ("v2.1.337"). Given it has `support`, then the version is marked with "⚠" and its hint says the version is older than the board supports or newer than it has been checked on.
14f. Given a live session has `menuUnread`, then its card says it is asking a question the board could not read and to answer it in its terminal, naming its version when that is outside the supported range.
14g. A session at the prompt can start working again without you: a background agent or task finishing wakes it, and it carries on. Given a session's reply box is open and holds text when `canReply` becomes false, then the box stays shown with its text, Send is disabled, and it says the session is working again and the reply is kept to send when it stops; when `canReply` is true again, Send is enabled. Given the box is empty, it is hidden as before. The text is never cleared except by a successful send.
14h. Given a live session has `backgroundAgents` above 0, then its card's details say how many background agents are running. Given its reply box is shown and it can be replied to, then the box says how many background agents are still running and that when one finishes the session carries on by itself; given its status is `shell`, the box says a background task is still running and the session may carry on when it finishes.
14i. A reply is tied to the reply the session was showing when typing began: the page notes the session's `replyKey` when the box goes from empty to holding text, and sends it as `expect`. Given the server refuses the reply because the session has moved on, then the text is kept, the reason is shown, the board refreshes, and the next Send is tied to what the session shows now.
21. Given a session has an away summary, then its title is marked as having a hint (dotted underline), and hovering the title, or focusing or tapping it, shows the summary with its age; moving away or tapping elsewhere hides it. The summary is not otherwise shown on the card, and the filter still searches it.
22. The header has a "formatted replies" toggle, on by default. On, the last reply renders headings, bold, italic, strikethrough, inline code, fenced code blocks, bulleted and numbered lists (including nested ones), tables, block quotes, horizontal rules and links. Off, the last reply is shown as raw text in a fixed-width font.
22a. Given formatted replies are on, then a fenced code block marked `mermaid` is drawn as a diagram, on the card and in the [Session view](session-view.md). Until it is drawn it shows as its source, like any code block. Other code blocks are unchanged.
22b. The Mermaid library is fetched only once a reply with a diagram is shown, from one pinned version checked against its integrity hash, and no reply text is sent anywhere to draw it. Given it cannot be loaded (offline, blocked, or the hash does not match), then every diagram stays as its source and the page works as before.
22c. Given a diagram's source is not valid Mermaid, then it stays as its source, with a hint that it could not be drawn. A diagram, drawn or not, is only drawn once per source and colour scheme, and the drawing is reused on later refreshes, so a refresh does not make a diagram flicker.
22d. Diagrams are drawn in Mermaid's strict security mode with plain-text labels: HTML in a label is shown as text, never as an element, and click handlers in the source do nothing. Diagrams follow the light or dark colour scheme, and are redrawn when it changes.
22e. A drawn diagram can be zoomed and panned inside its own box, without zooming or moving the page: Ctrl or Cmd with the scroll wheel (or a trackpad pinch) zooms about the pointer, a two-finger pinch zooms on a touch screen, double-click zooms in 2× there or, when zoomed, resets, and +, − and reset buttons in its corner do the same (shown on hover, focus or while zoomed, and always on a touch screen). Zoom runs from 1× to 8×. When zoomed, dragging pans, never past the diagram's edges; at 1× a plain scroll or a one-finger swipe scrolls the reply and the page as usual. Each diagram's zoom is kept for its card or the view across refreshes, until reset or the page is reloaded.
23. The toggle applies to every card at once, is remembered in the browser across reloads, and falls back to on when browser storage is unavailable. Changing it keeps each reply's expanded state.
24. Formatted replies are built from text that has already been HTML-escaped: HTML in a reply is shown as text, and only `http` and `https` links become links, opening in a new tab.
25. Given the last reply is longer than 3,000 characters, then the shown part starts at the beginning of a line, preceded by "…", and if the cut falls inside a fenced code block, the remainder is still shown as code. A "show full reply" link follows it and opens the [Session view](session-view.md).
26. The header has a "new session" button. Clicking it shows a "session" picker (a new session, then each recently closed session by title), a directory box, a permissions picker ("Auto", "Skip all prompts", "Ask for each tool"), and a "Start" button; Enter in the box also starts. For a new session the directory box is filled with the last directory started from (remembered in the browser) and suggests the distinct working directories of live and closed sessions, most recent first.
26a. Given a closed session is picked, then the directory box shows that session's directory and cannot be edited, and the button reads "Resume".
26b. Each closed card has a "resume" button that opens the form with that session picked.
26c. The permissions picker starts at the server's `permissionMode`; once changed, the choice is remembered in the browser and used from then on.
27. Given a directory or a picked session, when "Start" or "Resume" is pressed, then the directory or session id is posted to `/api/sessions/new` with the chosen mode; while sending, the button is disabled; on success the form closes and the header says what was started and whether a tab or a window was opened, with any note; on failure the reason is shown and the form is kept as it was.
28. The page declares an SVG tab icon in a `data:` URL: a window with touching red, yellow and green blocks at its top left and an asterisk inside, on a 32 by 32 pixel grid. Loading the page makes no request for an icon.
29. Given `unreadable` lists any files, then a line under the header, in the critical colour, says for each that the session with that pid is running but not on the board, names the file and the error, and suggests asking a Claude session to repair it. The line is hidden when the list is empty.
30. Given `unread` is above 0, then the header says after the refresh time how many transcripts are still being read. A live card with `loading` and no title or first prompt says "reading transcript…" as its title.
31. Given a live session has an `agent` name, then its card and the session view show it after the marker, in bold, followed by Claude Code's own name for the session in the muted colour, unless that is the same as the title. Clicking the name asks for a new one and posts it; the header says what it was changed to, or why not. The filter matches the name, and closing a session names it.

## Known implementation gaps

- No automated tests cover these criteria yet. Criteria 14 to 20 were checked by hand on the Android emulator on 16-11-2026, and 21 to 25 on 18-11-2026. Criteria 7 and 7a were checked on 30-11-2026 in headless Chrome against the live server at 1,280 px: across two refreshes, an idle session's open view kept its scroll position, its selected text and its DOM nodes while its age text updated in place, and a working session's view kept its selection. The other half of 7a (a held change appearing once the selection clears) was not exercised, because the working session's reply did not change during the run.
- Criteria 8a to 8f were checked on 07-12-2026 in Chrome on the Android emulator: on a Pixel Tablet AVD (1,280 px) with the real snapshot, and on the phone AVD (412 px). The warning, critical, reset, stale and no-data states were produced by setting the page's data over the DevTools protocol.
- Criteria 22a to 22d were checked on 13-12-2026 in Chrome on the Android tablet emulator, with a reply holding a valid diagram, an invalid one and a plain code block put into the page's data over the DevTools protocol: on the card and in the view the diagram was drawn, the invalid one and the code block stayed as source, and a label holding `<img onerror>` and `<script>` gave no element and ran nothing. The dark scheme and the offline fallback were not exercised. Criterion 22e was checked the same day on the card: the buttons, Ctrl + wheel (a plain wheel left the zoom alone), a mouse drag, a two-finger pinch at 1× and when zoomed, a one-finger drag when zoomed, and the zoom kept across a forced re-render of the card.
- The Markdown renderer covers the constructs in criteria 22 and 22a only. Images, footnotes, HTML blocks, reference-style links and table column alignment are shown as text or ignored.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
