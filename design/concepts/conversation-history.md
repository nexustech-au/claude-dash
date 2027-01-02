# Concept: Conversation history

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Let you read back through a session's conversation from the board: your earlier prompts and Claude's earlier replies, not only the last ones. Today going back means finding the session's terminal and scrolling. Requested in [issue #37](https://github.com/nexustech-au/claude-dash/issues/37).

## Boundaries

**Owns:**

- Reading a page of a session's conversation from its transcript, newer or older than a given point, without reading the whole transcript.
- What counts as an entry in the conversation, and how each is shortened for the page.
- The cursor that marks where a page starts and ends, and telling a caller when a cursor no longer fits the transcript.

**Does not own:**

- Finding a session's transcript, owned by [Session discovery](session-discovery.md).
- The card's summary of a transcript (title, last prompt, last reply, tickets, cost), owned by [Transcript digest](transcript-digest.md). History reads the same file separately and changes nothing in the digest.
- The route, its checks and its errors, owned by [HTTP API](http-api.md).
- Showing the entries and loading more as you scroll, owned by [Session view](session-view.md).

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Receives a session id, a direction and a cursor; returns a page of entries and the cursors either side of it | `implemented` |
| [Session discovery](session-discovery.md) | Asks for the transcript path of a live or closed session id | `implemented` |
| Claude Code transcripts (external) | Reads byte ranges of `~/.claude/projects/<dir>/<session id>.jsonl`, backwards or forwards from a cursor | `implemented` |

## What a transcript holds

Measured on 02-01-2027 on transcripts written by Claude Code 2.1.354 to 2.1.358:

- **Transcripts get large.** The largest on this machine was 159 MB and 94,836 records. A page must be read from a point in the file, never by reading the file from the start.
- **One reply is several records.** Claude Code writes each content block of an assistant message as its own record, sharing `message.id`: on average 2.1 records per message, up to 6. The blocks are `text`, `thinking` and `tool_use`. In one 18 MB transcript there were 350 text blocks against 751 tool calls and 632 thinking blocks, so text is a small part of the file.
- **Your prompts** are `user` records whose `message.content` is a string, or a list holding `text` (and `image`) blocks, without `isMeta`. Tool results are also `user` records, holding `tool_result` blocks.
- **Not everything in a user record is yours.** Background task notifications (`<task-notification>…`), slash-command echoes (`<command-name>…`, `<local-command-stdout>…`) and meta records (`isMeta`) are written as user records too. [Transcript digest](transcript-digest.md) already treats text starting with `<` or `Caveat:` as noise.
- **A compaction leaves a summary.** It writes a `system` record with subtype `compact_boundary` and a `user` record with `isCompactSummary` holding the summary Claude carries on from.
- **Subagents are elsewhere.** Records with `isSidechain` belong to subagents and are skipped, as the digest skips them.

## Design decisions

- **Entries are what you would want to reread, not the raw records.** A page is a list of entries, oldest first, each one of:
  - `prompt`: a prompt you typed, whole, with its time. An image in it is noted as "[image]".
  - `reply`: one text block from Claude, whole, with its time. Consecutive text blocks of one assistant message are joined into one reply.
  - `tools`: a run of tool calls between two text entries, as their names and counts ("Bash ×3, Edit, Read ×2"). A long stretch of work reads as one line, not hundreds.
  - `event`: a background task finishing, taken from its `<task-notification>` summary, because Claude's next reply is often an answer to it, and a reply with no prompt above it would read as out of place.
  - `compacted`: the point where the conversation was compacted, with the summary's first 300 characters. Everything above it is what Claude no longer holds in full.

  Thinking blocks, tool inputs and outputs, meta records and slash-command echoes are left out. The terminal shows them; the board is for reading the conversation.
- **Read from a point, in either direction, in bounded chunks.** The cursor is a byte offset into the transcript at a record boundary. An older page is read backwards from its cursor in 1 MB chunks, a newer one forwards. A request stops at 40 entries, or at 8 MB read, whichever comes first, and returns what it found with a cursor to carry on from. A stretch of tool calls with no text can take many megabytes, and one request must never block the server for long: reading gives way to other work between chunks, as the digest does.
- **The cursor names the file as well as the offset.** It is `<inode>:<offset>`. A transcript is appended to, but a session that is rewound or compacted by a newer Claude Code may rewrite it. A cursor whose inode no longer matches, or whose offset is past the end or not at a record boundary, is refused, and the caller starts again from the newest page.
- **The newest page first.** With no cursor, the page is the newest 40 entries, ending at the end of the transcript. That page's last `reply` is the last reply the card shows, and its last `prompt` is your last prompt in full, where the card has only the first 200 characters Claude Code's `last-prompt` record keeps.
- **Long entries are cut, and say so.** An entry's text is cut at 50,000 characters, keeping its start, and marked as cut. A page is held to 500 KB of text. The whole last reply stays available in the session data as it is now.
- **Read only.** History never writes to the transcript, and reads only the transcript of a session the board lists.

## Acceptance criteria

1. Given a session id in `live` or `closed`, when its history is asked for with no cursor, then the result is the newest entries of its transcript, oldest first, at most 40, with `before`, a cursor for reading older entries (absent when the page starts at the beginning of the transcript), and `after`, a cursor at the end of the transcript.
2. Given `before` from a page, when history is asked for older than it, then the result is the entries that come directly before that page, oldest first, at most 40, with its own `before` (absent at the start of the transcript). No entry appears on both pages, and none between them is skipped.
3. Given `after` from a page, when history is asked for newer than it, then the result is the entries written since, oldest first, at most 40, with a new `after`. Given nothing has been written since, then the result has no entries and the same `after`. A run of tool calls, or a reply, that carries on past the end of one page starts a new entry on the next, so a long stretch of work can read as two tool lines.
4. Given a `user` record without `isMeta` whose content is a string, or a list with `text` blocks, not starting with `<` or `Caveat:`, then it is a `prompt` entry with the whole text and its timestamp. The `<pasted_content …>` tags Claude Code wraps around pasted text are removed, keeping the text inside them. An `image` block in the list adds "[image]" to the text, on a line of its own.
5. Given consecutive `assistant` records of one message (the same `message.id`) with `text` blocks, then they make one `reply` entry, the texts joined in order with a blank line, with the timestamp of the first.
6. Given one or more `tool_use` blocks between two `prompt` or `reply` entries, then they make one `tools` entry listing each tool name once, in the order first used, with its count when more than one.
7. Given a user record holding a `<task-notification>`, then it makes an `event` entry with the notification's `<summary>` text, or "background task finished" when it has none.
8. Given a `user` record with `isCompactSummary`, then it makes a `compacted` entry with the first 300 characters of the summary.
9. Records with `isSidechain`, `thinking` blocks, `tool_result` blocks, `isMeta` records, other text starting with `<` or `Caveat:`, and record types other than `user` and `assistant`, make no entry.
10. An entry's text longer than 50,000 characters is cut to its first 50,000 and carries `cut: true`. A page stops early, with a cursor to carry on, rather than hold more than 500 KB of entry text.
11. Given a page would need more than 8 MB of the transcript read to find 40 entries, then reading stops there and the page returns the entries found so far, possibly none, with a cursor from which the next request carries on.
12. Given a cursor whose inode differs from the transcript's, whose offset is past the end of the file, or whose offset is not at the start of a record, then nothing is read and the request is refused as a stale cursor.
13. Given a session id in neither `live` nor `closed`, or one whose transcript cannot be found, then the request is refused as not found.
14. Reading a page gives way to other work after each 1 MB chunk, so `/healthz` and `/api/sessions` go on answering while it reads ([Transcript digest](transcript-digest.md) criterion 10a).
15. A record cut off at the end of the file (still being written) is not read as an entry, and `after` stops before it, so the next newer page picks it up whole.

## Known implementation gaps

- `history.ts` holds the reading; `test/conversation-history.test.ts` (`bun test`) covers criteria 1 to 12 and 15 against made-up transcripts. Criteria 13 and 14 were checked by hand on 02-01-2027 through the running service: a session not on the board gave 404, a stale cursor 409 and a malformed one 400. On the largest transcript on this machine (159 MB), the newest page took 14 ms and each older page under 10 ms.
- Whether a newer Claude Code rewrites a transcript in place (on rewind, or when compacting) has not been seen. Criterion 12 makes a rewrite safe, at the cost of starting again from the newest page.

## Change history

Recorded in [`../changelog.md`](../changelog.md).
