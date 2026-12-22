// Transcript digest criteria 10 to 10c (design/concepts/transcript-digest.md): transcripts are read
// in chunks, give way between them, and carry on from where they were when appended to.
import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest } from "../server.ts";

const dir = mkdtempSync(join(tmpdir(), "reading-"));
let n = 0;
const file = () => join(dir, `t${n++}.jsonl`);
const says = (text: string) => JSON.stringify({ type: "assistant", cwd: "/work/garden", message: { content: [{ type: "text", text }] } });
const title = (t: string) => JSON.stringify({ type: "ai-title", aiTitle: t });

test("an append is added to what was read, keeping earlier fields", async () => {
  const p = file();
  writeFileSync(p, title("Garden planner") + "\n" + says("one") + "\n");
  expect(await digest(p)).toMatchObject({ title: "Garden planner", lastAssistant: "one", startCwd: "/work/garden" });
  appendFileSync(p, says("two") + "\n");
  expect(await digest(p)).toMatchObject({ title: "Garden planner", lastAssistant: "two" });
});

test("a half-written last line waits for its end; a whole one with no line break counts once", async () => {
  const p = file(), two = says("two é");
  writeFileSync(p, says("one") + "\n" + two.slice(0, 30));
  expect((await digest(p)).lastAssistant).toBe("one");
  appendFileSync(p, two.slice(30));
  expect((await digest(p)).lastAssistant).toBe("two é");
  appendFileSync(p, "\n" + says("three") + "\n");
  expect((await digest(p)).lastAssistant).toBe("three");
});

test("a line longer than several chunks is read whole", async () => {
  const p = file(), long = "é".repeat(1_700_000);
  writeFileSync(p, says("one") + "\n" + says(long) + "\n" + title("After") + "\n");
  const d = await digest(p);
  expect(d.lastAssistant === long).toBe(true);
  expect(d.title).toBe("After");
});

test("a shortened, replaced or rewritten file is read again from the start", async () => {
  const p = file(), start = title("Old") + "\n" + says("one") + "\n";
  writeFileSync(p, start);
  await digest(p);
  writeFileSync(p, says("short") + "\n");
  expect(await digest(p)).toMatchObject({ lastAssistant: "short" });
  expect((await digest(p)).title).toBeUndefined();
  writeFileSync(p, says("a longer rewrite in the same file") + "\n" + says("end") + "\n");
  expect((await digest(p)).lastAssistant).toBe("end");
  writeFileSync(p + ".new", title("New") + "\n" + says("x".repeat(500)) + "\n");
  renameSync(p + ".new", p);
  expect((await digest(p)).title).toBe("New");
});

test("callers at the same moment share one read and get the same digest", async () => {
  const p = file();
  writeFileSync(p, says("one") + "\n");
  const [a, b] = await Promise.all([digest(p), digest(p)]);
  expect(a).toBe(b);
});

test("other work runs while a large transcript is read", async () => {
  const p = file();
  writeFileSync(p, (says("x".repeat(1000)) + "\n").repeat(12_000)); // about 13 MB
  let turns = 0, done = false;
  const other = (async () => { while (!done) { turns++; await new Promise((r) => setImmediate(r)); } })();
  await digest(p);
  done = true;
  await other;
  expect(turns).toBeGreaterThan(10);
});
