# Concept: Question answering

Part of `claude-dash`'s design. See [`../README.md`](../README.md) for how this folder is used.

## Purpose

Show a question Claude asked with options (an `AskUserQuestion` call) on the session's card, and answer it from there, without finding and switching to the session's terminal tab. The answer is recorded exactly as if it had been chosen in the terminal.

## Boundaries

**Owns:**

- Reading the question menu from the session's terminal screen: the question tabs and which are answered, the question on screen, its options and descriptions, whether it is single or multiple choice, the highlighted row, the ticked options, and the review screen.
- Checking that the menu on screen is the one the answer was made for.
- Turning an answer into key presses, sending them one step at a time, and confirming the menu moved on.

**Does not own:**

- Who may call it, owned by [HTTP API](http-api.md).
- The form on the card, owned by [Dashboard UI](dashboard-ui.md).
- Whether the session is waiting on you, owned by [Attention classification](attention-classification.md) from the registry's `waiting` status.
- Permission prompts and MCP servers' input requests, owned by [Permission answering](permission-answering.md), which answers them through Claude Code's hooks.

## Interactions

| Interacts with | Nature of the interaction | Status |
| --- | --- | --- |
| [HTTP API](http-api.md) | Supplies the on-screen `menu` for each session waiting on input; receives one page's answer and returns what came next (`next question`, `review` or `answered`) or a reason for refusal | `implemented` |
| Claude Code session registry (external) | Reads `pid`, `status` and `waitingFor`; a menu is only read for `waiting` / `input needed` | `implemented` |
| macOS Terminal (external) | `osascript terminal.applescript screen` reads the tab's text; `keys` sends one step of key presses | `implemented` |

## How the menu behaves

Measured on Claude Code 2.1.327 in Terminal on 18-11-2026, with a throwaway session asking known questions:

- **The open question is not in the transcript.** The `AskUserQuestion` tool call is written to the transcript only once it is answered. In a session that wrote a sentence and then asked, the sentence was written and the question was not, and nothing more was written in six minutes of waiting. A session that had been waiting more than an hour did have the question in its transcript. The screen is the only reliable source for an open question.
- The menu is drawn at the bottom of the tab: a rule (`────`), a tab bar (`☐`/`☒` and each question's header, with `←` and `✔ Submit →` when there are several questions), the question text, the numbered options with their descriptions indented below, "Type something", a rule, "Chat about this", and a footer starting "Enter to select". Multiple-choice options carry `[ ]` or `[✔]`. The highlighted row starts with `❯`.
- Every `do script` write ends with a line feed, which the menu reads as Enter. No write can avoid it, so every step is built to end at the place where Enter does the intended thing.
- Single choice: down-arrows to the option, then Enter, picks it and moves to the next question. A number key also picks an option, but the Enter that follows then lands on the next question and acts there.
- Multiple choice: Enter ticks or unticks the highlighted option and leaves the highlight where it is. Number keys sent in the same write as arrow keys were ignored. Under the options are "Type something", then "Next" (or "Submit" on the last question); Enter on that row moves on.
- "Type something" (single choice): with that row highlighted, typed text goes into it, and Enter submits it as the answer.
- Several questions end with a review screen listing each question (`●`) and its answer (`→`), with "Submit answers" highlighted. A single question has no review screen: answering it submits.
- Up from the first option wraps to the last row ("Chat about this"), which declines the question. The highlight cannot be reset by pressing up repeatedly, so its position is read from the screen.
- The folder-trust prompt shown when starting Claude Code in an untrusted folder ignored a number key and took the line feed as Enter on its highlighted option. It is not a question menu and is not answered by this concept. A session at it is not registered yet, and is listed as `starting` by [Session discovery](session-discovery.md).

Measured again on Claude Code 2.1.337 on 06-12-2026, with three throwaway sessions:

- **A long typed answer is read as a paste, line feed included.** Arrows, text and the write's line feed arrive in one burst. A short answer ("my own green") was submitted by the line feed. A 120-character answer was not: the line feed was taken into the text as part of a paste, the "Type something" row then showed the text as `3. A deep forest green…` with the highlight on it, and a further Enter submitted the text with a stray character at its end. Wrapping the text in bracketed-paste markers (`ESC [200~` … `ESC [201~`) made the line feed act as Enter for both a short and a long answer.
- **The "Type something" row shows what was typed in it.** Its placeholder is "Type something." (single choice) or "[ ] Type something" (multiple choice); once text is in it, the row shows the text instead, wrapped onto indented lines when long. It is always the last numbered row above the rule (single choice) or above "Next" / "Submit" (multiple choice).
- **A long or multi-line question is drawn with a `│ ` gutter**, on the question page and on the review screen. On the review screen such a question's lines read `│ ● first line` and `│   next line`; its answer stays `→ answer`, wrapped onto lines indented by three spaces. A question that fits on one line has no gutter.
- **A question whose options have previews uses a different layout.** The options sit in a narrow left column with no descriptions and no "Type something" row; a box (`┌ │ └`) beside them, starting at the same column on every line, shows the preview of the highlighted option only; "Notes: press n to add notes" sits under the box. The box changes as the highlight moves. Since every write ends in Enter, the highlight cannot be moved to read another option's preview without picking that option.

Measured again on Claude Code 2.1.345 on 11-12-2026, with two throwaway sessions. The menu was redrawn in 2.1.339 (2.1.339 is the first installed version without the old layout's strings); sessions on earlier versions still draw the old one, so both are read:

- Every line of the menu is indented by two spaces. Below the rule, the tab bar is `Ask · <header>` for one question, or `Ask  <header>   <header>   Submit` for several, with ` ✔` after the header of each question answered. There are no `☐`/`☒` markers and no `←`/`→`. A multiple-choice question counts as answered once one option is ticked.
- The question, the numbered options (`❯ 1. Red`), their descriptions and `[ ]`/`[✔]` ticks are drawn as before, relative to that indent. The free-text row reads "Type something else". There is no rule, and no "Chat about this", below the options.
- The footer starts `↑/↓ to navigate`: "· enter to select · esc to cancel" for one question, with "· ←/→ to switch" added for several, "· space to toggle" on a multiple-choice page, and "· enter to submit · ctrl+g to edit in …" while the free-text row is highlighted.
- The keys behave as before: arrows then Enter picks an option; Enter on a multiple-choice option ticks it; the row after the free-text row is "Next"; a bracketed paste into the highlighted free-text row followed by Enter submits it; Enter on the empty free-text row does nothing but keep it highlighted. A single question still has no review screen.
- The review screen has no heading. Each question is one line, `<header>:  <answer>`, followed by `❯ 1. Submit answers` and `2. Cancel`.
- No question with previews was drawn: the session's model left `preview` out when asked for one, so the new preview layout has not been seen.

## Design decisions

- **The screen is the source.** Because the open question is not in the transcript, the card shows the menu read from the terminal, one page at a time: the question on screen, or the review screen. Answering a page moves the terminal to the next page, and the card follows.
- **Read the screen before every step.** Moves are computed from where the highlight is, and ticks from what is ticked, not from assumptions, so a highlight you moved in the terminal does not cause a wrong answer.
- **Arrows and Enter only.** Number keys behaved differently depending on what followed them; arrows followed by the write's own Enter behaved the same way every time.
- **Refuse rather than guess.** An answer names the question text and option labels it was made for. If the screen shows anything else, nothing is sent. A multiple-choice toggle that does not show up on screen stops the remaining steps.
- **Read menus only for sessions waiting on input,** at most every two seconds each, so a dashboard refresh does not script every Terminal tab.
- **Free text only for single-choice questions that have a "Type something" row.** Typed text has line breaks replaced by spaces and control characters removed, as in [Prompt delivery](prompt-delivery.md), so it cannot end the paste markers it is sent between. It is sent as a bracketed paste so that the write's own line feed submits it whatever its length.
- **The "Type something" row is never an option.** It is found by position (the last numbered row, except in the preview layout, which has none), not by its placeholder, so text typed into it is read as `typed` rather than as an extra option. Answering with the text already in the row submits it as it stands; answering with other text is refused, since it would be appended.
- **Show the preview the terminal shows.** Only the highlighted option's preview is on screen, and reading another would mean picking it, so the menu carries the one preview there is, on the option it belongs to.
- **The review lists every answered question,** gutter or not, with wrapped question and answer lines joined, so the review on the card is the summary the terminal shows. From 2.1.339 the review names each question by its header, so the header stands as the question.
- **Read both layouts.** The layout is chosen from the line below the menu's rule: a `☐`/`☒` tab bar is the old layout, `Ask` the new one. The new layout's indent is removed first, so options, descriptions, ticks and the Next row are read by the same rules in both.
- **The menu is the last thing drawn, except a session's name.** A named session (`/rename`) has its name drawn in a rule under the menu (`──── Garden planner ─`). That rule is skipped; anything else under the footer means the screen is not a menu.

## Acceptance criteria

1. Given a live session with status `waiting` and `waitingFor` `input needed` whose Terminal tab shows a question menu, in the layout of Claude Code 2.1.327 to 2.1.337 or of 2.1.339 and later (the supported range is in the [design README](../README.md#supported-claude-code-versions)), then `/api/sessions` includes `menu` for it: `kind: "question"`, the `tabs` (header and whether answered), the `question` text without any `│` gutter, `multi`, the `options` (label, description, and for multiple choice whether ticked) and the highlighted row (`cursor`), whether there is a "Type something" row (`freeText`) and any text already typed in it (`typed`). Given the tab shows the review screen, then `menu` has `kind: "review"`, the `tabs`, each answered question with its answer (questions drawn with a gutter included; wrapped lines joined; from 2.1.339 the question is its header), whether any are unanswered, and whether "Submit answers" is highlighted.
1a. Given the "Type something" row holds typed text, then the text is `typed` and is not one of the `options`.
1b. Given the question uses the preview layout, then the options are read from the left column only, `freeText` is false, and the highlighted option carries the box's contents as `preview` (lines kept, border removed); no other option has a `preview`, and nothing from the box or "Notes" line is in any label or description.
1c. Given a live session with status `waiting` and `waitingFor` `input needed` whose menu cannot be read (an unknown layout, an MCP server's input form, or a terminal that is not Terminal) and which has no open input request ([Permission answering](permission-answering.md) criterion 9), then `/api/sessions` has `menuUnread: true` for it, and its card and view say it is asking a question or for input the board could not read, to answer in its terminal, adding when its version is outside the supported range.
2. Given any other session, or a tab whose bottom is not a question menu, then there is no `menu`.
3. Given an answer naming a question text and option labels that match the menu on screen, and a valid choice, then the keys are sent and the request returns what the screen shows next: `next question`, `review`, or `answered` once the menu has gone or the session is no longer waiting.
4. Given the session is not live, or not `waiting`, then nothing is sent and the request is refused.
5. Given the question text or option labels differ from the menu on screen, then nothing is sent and the request is refused as showing a different question.
6. Given a single-choice answer with anything other than exactly one option or a non-empty text, or a multiple-choice answer with no options or with text, or text for a question with no "Type something" row, or an option number out of range, then nothing is sent and the request is refused as invalid.
6a. Given a text answer while the "Type something" row already holds typed text: if the answer is that text, then the highlight is moved to the row and Enter is sent, with no text; otherwise nothing is sent and the request is refused.
7. Given a single-choice answer, then the highlight is moved from its position on screen to the chosen option (or the "Type something" row, followed by the text between bracketed-paste markers) and Enter is sent once, in one write. Given a text answer of any length up to the limit, then that one write submits it.
8. Given a multiple-choice answer, then each option whose ticked state on screen differs from the answer is toggled with one move and one Enter, and the screen is re-read to confirm the toggle; then the highlight is moved to the "Next" or "Submit" row and Enter is sent. Given a toggle does not show up on screen, then no further keys are sent and the request fails.
9. Given `{"review": "submit"}` and the review screen with "Submit answers" highlighted, then Enter is sent; otherwise nothing is sent and the request is refused.
10. Given the screen still shows the same page 5 seconds after the last step, then the request fails, saying the keys were sent.
11. Free text has line breaks replaced by spaces and control characters removed, and is at most 1,000 characters.

## Known implementation gaps

- Only Terminal is supported, as for [Prompt delivery](prompt-delivery.md).
- Free text on multiple-choice questions, per-option notes, and "Chat about this" are not offered.
- An option label or question long enough to wrap in the terminal is read as wrapped text; a wrapped label is taken as the start of its description. In the preview layout the left column is narrow, so a long label wraps sooner.
- Only the highlighted option's preview is shown; the others cannot be read without picking them.
- Descriptions of options in the preview layout are not on screen, so they are not shown.
- The menu's layout is Claude Code's, not a published interface. A change to its markers or rows makes the board show no `menu` (criterion 2) or refuse (criterion 5) rather than misanswer.
- Criteria 1, 3, 8 and 9 were checked on 11-12-2026 on Claude Code 2.1.327, the oldest version questions are answered on, through the board's API; its screens are in the tests.
- Criteria 1, 1a, 1b and 7 were checked by hand on 06-12-2026 against throwaway sessions on Claude Code 2.1.337 (a preview question, a long multi-line question, a 120-character typed answer) and through the card on the Android emulator.
- `test/question-menu.test.ts` (`bun test`) covers criteria 1, 1a and 1b against menus captured from Claude Code 2.1.337, and criterion 1 against menus captured from 2.1.345 (one question, the free-text row highlighted, two questions, multiple choice with a tick, the review). On 11-12-2026 criteria 1, 3, 7, 8 and 9 were checked on 2.1.345 through the API against a throwaway session: two questions (single choice, then two ticks), the review submitted, and one question answered with typed text.
- In the 2.1.339 layout, the preview layout and the free-text row holding typed text have not been seen. Text typed there is assumed to replace "Type something else" as it replaced "Type something."; a preview question that does not parse shows no `menu` (criterion 2). The other criteria have no automated tests: they send keys to a live Terminal tab. On 18-11-2026 criteria 1 to 3, 5, 7 to 9 and 11 were checked by hand against a throwaway session: through the API (three questions: single choice, multiple choice, typed text; then review) and through the card on the Android emulator (two questions, then review).

## Change history

Recorded in [`../changelog.md`](../changelog.md).
