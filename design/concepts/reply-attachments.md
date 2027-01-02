# Concept: Reply attachments

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Let a reply carry an image or a PDF, such as a screenshot from the phone, so a session can be shown what you are looking at. The file is saved on the Mac and its path goes into the reply, and Claude reads it as it reads any file you name. Requested in [issue #38](https://github.com/nexustech-au/claude-dash/issues/38).

## Boundaries

**Owns:**

- Accepting an uploaded file for a live session, checking its type and size, and saving it.
- Where attachments are kept, and removing them after 7 days.

**Does not own:**

- Sending the reply, owned by [Prompt delivery](prompt-delivery.md). The path is ordinary text in the reply.
- Reading the file, which Claude Code does with its Read tool. In a session that asks for each tool, reading a file outside the project asks first, and that prompt is answered like any other ([Permission answering](permission-answering.md)).
- The attach button, owned by [Dashboard UI](dashboard-ui.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Serves `POST /api/sessions/<id>/attach` | `implemented` |
| [Dashboard UI](dashboard-ui.md) | The attach button uploads a file and puts the returned path into the reply box | `implemented` |
| [Prompt delivery](prompt-delivery.md) | The path reaches the session inside the reply's text | `implemented` |

## How Claude Code takes an image

Measured on 02-01-2027 on Claude Code 2.1.358: a prompt naming a PNG's absolute path ("What app is shown in /…/shot.png?") made the session read the file with its Read tool and describe the image correctly. No paste or drag is needed, so a path typed into the terminal is enough.

## Design decisions

- **A path, not a paste.** Claude Code can take an image pasted from the Mac's clipboard, but the board cannot reach the clipboard of the phone, and pasting into a terminal by script is fragile. A path is plain text, which prompt delivery already types reliably.
- **Kept in the user's Caches, with no spaces in the path.** `~/Library/Caches/session-board/attachments/<yyyy-mm-dd>/<hhmmss>-<8 hex>.<ext>`: a cache is where macOS expects files that can be removed, and a path without spaces cannot be misread where it sits in a sentence. The folder is readable by you only.
- **Images and PDFs only, up to 10 MB.** These are what Claude reads as images and documents. The type is checked against the file's first bytes, not only the header the browser sends.
- **Kept for 7 days.** Long enough for a session to come back to it, short enough that photos do not pile up.

## Acceptance criteria

1. `POST /api/sessions/<id>/attach` with a body of a PNG, JPEG, GIF, WebP or PDF file, and the matching `Content-Type` (`image/png`, `image/jpeg`, `image/gif`, `image/webp` or `application/pdf`), saves the file and returns `{"ok": true, "path": "<absolute path>"}`.
2. The file is saved at `~/Library/Caches/session-board/attachments/<yyyy-mm-dd>/<hhmmss>-<8 hex digits>.<png|jpg|gif|webp|pdf>`, local time, with the folder readable by you only (mode 700) and the file mode 600. The path holds no spaces.
3. Given a `Content-Type` not in that list, or a body whose first bytes do not match it, then it returns 415 and saves nothing.
4. Given a body over 10 MB, or empty, then it returns 413 or 400 and saves nothing.
5. Given a session id that is not running, then it returns 404 and saves nothing.
6. The route requires the board's `Host` and `Origin` as the other write routes do ([HTTP API](http-api.md) criterion 8), and a cross-site page cannot send it, since none of the accepted types is a CORS-safelisted `Content-Type`.
7. Attachments older than 7 days are removed when the server starts and every hour, and a date folder left empty is removed with them.

## Known implementation gaps

- Other files, such as logs or text, are not accepted: paste their text into the reply instead.

## Checks

On 03-01-2027, against a server from this branch: a PNG with its own type was saved (mode 600, folders 700) and its path returned; the same PNG sent as `image/jpeg` got 415; no `Origin`, or the agent header, got 403; 11 MB got 413; a session not running got 404. Through the page, a generated PNG put into the reply box's file input was uploaded, its path landed at the cursor with "attached test.png" shown, and the reply sent to a live session; Claude read the image and answered "ZEBRA 42".

## Change history

Recorded in [`../changelog.md`](../changelog.md).
