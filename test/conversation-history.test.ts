// Conversation history criteria 1 to 12 and 15 (design/concepts/conversation-history.md),
// against made-up transcripts in a temporary folder.
import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BadCursor, MAX_TEXT, PAGE, StaleCursor, readHistory, type Entry } from "../history.ts";

const dir = mkdtempSync(join(tmpdir(), "history-"));
let n = 0;
const file = (records: object[], tail = "") => {
  const p = join(dir, `t${n++}.jsonl`);
  writeFileSync(p, records.map((r) => JSON.stringify(r) + "\n").join("") + tail);
  return p;
};
const ts = (i: number) => new Date(Date.UTC(2027, 0, 2, 0, 0, i)).toISOString();
const prompt = (text: string, i = 0, extra: object = {}) => ({ type: "user", timestamp: ts(i), message: { role: "user", content: text }, ...extra });
const said = (text: string, id = `m${n}-${text}`, i = 0) => ({ type: "assistant", timestamp: ts(i), message: { id, content: [{ type: "text", text }] } });
const tool = (name: string, id = `t-${Math.random()}`) => ({ type: "assistant", timestamp: ts(0), message: { id, content: [{ type: "tool_use", id, name, input: {} }] } });
const result = () => ({ type: "user", timestamp: ts(0), message: { content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } });
const kinds = (es: Entry[]) => es.map((e) => `${e.kind}:${e.text}`);

test("the newest page is the conversation, oldest first, with cursors (criterion 1)", async () => {
  const p = file([prompt("hello", 1), said("hi there", "a", 2), prompt("next", 3), said("done", "b", 4)]);
  const page = await readHistory(p);
  expect(kinds(page.entries)).toEqual(["prompt:hello", "reply:hi there", "prompt:next", "reply:done"]);
  expect(page.entries[0].at).toBe(ts(1));
  expect(page.before).toBeUndefined(); // the page starts at the beginning
  expect(page.after).toBe(`${statSync(p).ino}:${statSync(p).size}`);
});

test("older pages join up with no entry twice and none skipped (criteria 1 and 2)", async () => {
  const recs: object[] = [];
  for (let i = 0; i < 100; i++) recs.push(prompt(`p${i}`), tool("Bash"), result(), said(`r${i}`, `m${i}`));
  const p = file(recs);
  const seen: string[] = [];
  let page = await readHistory(p), pages = 1;
  expect(page.entries.length).toBe(PAGE);
  seen.unshift(...kinds(page.entries));
  while (page.before) { page = await readHistory(p, { before: page.before }); seen.unshift(...kinds(page.entries)); pages++; }
  const all: string[] = [];
  for (let i = 0; i < 100; i++) all.push(`prompt:p${i}`, "tools:Bash", `reply:r${i}`);
  expect(seen).toEqual(all);
  expect(pages).toBe(Math.ceil(300 / PAGE));
});

test("newer entries come from the after cursor (criterion 3)", async () => {
  const p = file([prompt("one"), said("two", "a")]);
  const first = await readHistory(p);
  const none = await readHistory(p, { after: first.after });
  expect(none.entries).toEqual([]);
  expect(none.after).toBe(first.after);
  appendFileSync(p, JSON.stringify(prompt("three")) + "\n" + JSON.stringify(said("four", "b")) + "\n");
  const more = await readHistory(p, { after: first.after });
  expect(kinds(more.entries)).toEqual(["prompt:three", "reply:four"]);
  expect((await readHistory(p, { after: more.after })).entries).toEqual([]);
});

test("a prompt is your text, whole, with images noted and paste wrappers removed (criterion 4)", async () => {
  const long = "x".repeat(5000);
  const p = file([
    prompt(long),
    prompt("\n\n<pasted_content id=\"ab12\">\nthe log\n</pasted_content id=\"ab12\">\nwhat is wrong?"),
    { type: "user", timestamp: ts(0), message: { content: [{ type: "text", text: "look" }, { type: "image", source: {} }] } },
    { type: "user", timestamp: ts(0), message: { content: [{ type: "image", source: {} }] } },
  ]);
  const es = (await readHistory(p)).entries;
  expect(es.map((e) => e.text)).toEqual([long, "the log\n\nwhat is wrong?", "look\n[image]", "[image]"]);
});

test("one message's text blocks make one reply; tool calls between make one line (criteria 5 and 6)", async () => {
  const p = file([
    prompt("go"),
    said("first part", "m1"), said("second part", "m1"),
    tool("Bash"), result(), tool("Read"), result(), tool("Bash"), result(), tool("Edit"),
    said("finished", "m2"),
  ]);
  expect(kinds((await readHistory(p)).entries)).toEqual(["prompt:go", "reply:first part\n\nsecond part", "tools:Bash ×2, Read, Edit", "reply:finished"]);
});

test("a background task finishing is an event (criterion 7)", async () => {
  const p = file([
    prompt("<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"build\" completed</summary>\n</task-notification>"),
    prompt("<task-notification>\n<task-id>b2</task-id>\n</task-notification>"),
  ]);
  expect(kinds((await readHistory(p)).entries)).toEqual(['event:Background command "build" completed', "event:background task finished"]);
});

test("a compaction is a divider with the summary's start (criterion 8)", async () => {
  const p = file([prompt("This session is being continued. " + "s".repeat(400), 0, { isCompactSummary: true, isVisibleInTranscriptOnly: true })]);
  const [e] = (await readHistory(p)).entries;
  expect(e.kind).toBe("compacted");
  expect(e.text.length).toBe(300);
});

test("what is not conversation makes no entry (criterion 9)", async () => {
  const p = file([
    prompt("sidechain", 0, { isSidechain: true }),
    prompt("meta", 0, { isMeta: true }),
    prompt("<command-name>/clear</command-name>"),
    prompt("Caveat: the messages below"),
    result(),
    { type: "assistant", timestamp: ts(0), message: { id: "t", content: [{ type: "thinking", thinking: "hmm" }] } },
    { type: "system", subtype: "compact_boundary", timestamp: ts(0) },
    { type: "last-prompt", lastPrompt: "x" },
    "not json at all",
    prompt("real"),
  ]);
  expect(kinds((await readHistory(p)).entries)).toEqual(["prompt:real"]);
});

test("a long entry is cut and says so (criterion 10)", async () => {
  const p = file([said("y".repeat(MAX_TEXT + 10), "big")]);
  const [e] = (await readHistory(p)).entries;
  expect(e.text.length).toBe(MAX_TEXT);
  expect(e.cut).toBe(true);
});

test("a page stops before 500 KB of text, and the next page carries on (criterion 10)", async () => {
  const recs: object[] = [];
  for (let i = 0; i < 20; i++) recs.push(said(`${i}:` + "z".repeat(40_000), `m${i}`));
  const p = file(recs);
  const page = await readHistory(p);
  expect(page.entries.length).toBe(12); // 12 × 40 KB fits in 500 KB, 13 does not
  expect(page.entries[0].text.startsWith("8:")).toBe(true);
  const older = await readHistory(p, { before: page.before! });
  expect(older.entries.map((e) => e.text.split(":")[0])).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
});

test("reading stops after 8 MB with what it found, and carries on from there (criterion 11)", async () => {
  const recs: object[] = [prompt("early")];
  // 12 MB of tool results with no text between the prompt and the end.
  const big = { type: "user", timestamp: ts(0), message: { content: [{ type: "tool_result", tool_use_id: "x", content: "q".repeat(300_000) }] } };
  for (let i = 0; i < 40; i++) recs.push(big);
  recs.push(said("late", "l"));
  const p = file(recs);
  const page = await readHistory(p);
  expect(kinds(page.entries)).toEqual(["reply:late"]);
  expect(page.before).toBeDefined();
  let rest = await readHistory(p, { before: page.before! });
  while (!rest.entries.length && rest.before) rest = await readHistory(p, { before: rest.before });
  expect(kinds(rest.entries)).toEqual(["prompt:early"]);
});

test("a stale or malformed cursor is refused (criterion 12)", async () => {
  const p = file([prompt("a"), prompt("b")]);
  const { ino, size } = statSync(p);
  await expect(readHistory(p, { before: `${ino + 1}:0` })).rejects.toBeInstanceOf(StaleCursor);
  await expect(readHistory(p, { before: `${ino}:${size + 5}` })).rejects.toBeInstanceOf(StaleCursor);
  await expect(readHistory(p, { before: `${ino}:3` })).rejects.toBeInstanceOf(StaleCursor); // mid-record
  await expect(readHistory(p, { before: "nonsense" })).rejects.toBeInstanceOf(BadCursor);
  await expect(readHistory(p, { before: `${ino}:0`, after: `${ino}:0` })).rejects.toBeInstanceOf(BadCursor);
});

test("a record still being written is not read, and is picked up whole later (criterion 15)", async () => {
  const half = JSON.stringify(said("coming", "c"));
  const p = file([prompt("first")], half.slice(0, 20));
  const page = await readHistory(p);
  expect(kinds(page.entries)).toEqual(["prompt:first"]);
  appendFileSync(p, half.slice(20) + "\n");
  expect(kinds((await readHistory(p, { after: page.after })).entries)).toEqual(["reply:coming"]);
});
