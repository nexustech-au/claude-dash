// Attention classification 2c and prompt delivery 10c (design/concepts/): Claude Code keeps a session
// `busy` while a background agent runs, even once its main thread has ended its turn at the prompt.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, promptReady } from "../server.ts";

const dir = mkdtempSync(join(tmpdir(), "beside-agents-"));
let n = 0;
const transcript = (...records: object[]) => {
  const p = join(dir, `t${n++}.jsonl`);
  writeFileSync(p, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return p;
};
const ask = { type: "assistant", timestamp: "2026-12-18T05:28:07Z", message: { stop_reason: "end_turn", content: [{ type: "text", text: "Shall I open the pull request?" }] } };
const turnEnd = { type: "system", subtype: "turn_duration", durationMs: 1000 };
const bookkeeping = { type: "data-flow-records" };
const notice = { type: "user", timestamp: "2026-12-18T05:40:00Z", message: { content: "<task-notification>…</task-notification>" } };

test("a turn end followed only by bookkeeping is at the prompt", async () => {
  expect((await digest(transcript(ask, turnEnd, bookkeeping, bookkeeping))).turnEnded).toBe(true);
});

test("anything the main thread records after the turn end means it is not", async () => {
  expect((await digest(transcript(ask, turnEnd, notice))).turnEnded).toBe(false);
  expect((await digest(transcript(ask))).turnEnded).not.toBe(true);
});

test("busy with a running agent and an ended turn can be replied to", async () => {
  const d = await digest(transcript(ask, turnEnd, bookkeeping));
  expect(promptReady("busy", d, 1)).toEqual({ besideAgents: true, ready: true });
});

test("busy with no running agent stays working, whatever the transcript says", async () => {
  const d = await digest(transcript(ask, turnEnd));
  expect(promptReady("busy", d, 0)).toEqual({ besideAgents: false, ready: false });
});

test("busy mid-turn stays working even with agents running", async () => {
  const d = await digest(transcript(ask, turnEnd, notice));
  expect(promptReady("busy", d, 2)).toEqual({ besideAgents: false, ready: false });
});

test("waiting is never treated as at the prompt", async () => {
  const d = await digest(transcript(ask, turnEnd));
  expect(promptReady("waiting", d, 1).ready).toBe(false);
  expect(promptReady("idle", d, 0).ready).toBe(true);
});
