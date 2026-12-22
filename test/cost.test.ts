// Transcript digest criteria 3 and 3a (design/concepts/transcript-digest.md): the cost-state record
// is written when a session exits, so API calls after it make its total stale.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, costOf } from "../server.ts";

const dir = mkdtempSync(join(tmpdir(), "cost-"));
let n = 0;
const transcript = (...records: object[]) => {
  const p = join(dir, `t${n++}.jsonl`);
  writeFileSync(p, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return p;
};
const cost = (usd: number, totalDuration?: number) => ({ type: "cost-state", totalCostUSD: usd, totalDuration });
const reply = { type: "assistant", timestamp: "2026-12-17T00:00:00Z", message: { content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1 } } };

test("no cost-state: cost absent, not zero", async () => {
  const d = await digest(transcript(reply));
  expect(d.costUsd).toBeUndefined();
  expect(costOf(d, undefined)).toEqual({ costUsd: undefined, costStale: undefined });
});

test("cost-state last: current", async () => {
  const d = await digest(transcript(reply, cost(2.5)));
  expect(d.costUsd).toBe(2.5);
  expect(d.costStale).toBe(false);
  expect(costOf(d, undefined)).toEqual({ costUsd: 2.5, costStale: undefined });
});

test("API calls after cost-state: stale, shown as at least", async () => {
  const d = await digest(transcript(reply, cost(512.29), reply));
  expect(d.costStale).toBe(true);
  expect(costOf(d, undefined)).toEqual({ costUsd: 512.29, costStale: true });
});

test("a stale zero says nothing", async () => {
  const d = await digest(transcript(cost(0), reply));
  expect(costOf(d, undefined)).toEqual({ costUsd: undefined, costStale: undefined });
});

test("a later cost-state makes it current again", async () => {
  const d = await digest(transcript(cost(1), reply, cost(3)));
  expect(d.costStale).toBe(false);
  expect(d.costUsd).toBe(3);
});

test("a running total at least the transcript's wins, and is current", async () => {
  expect(costOf(await digest(transcript(reply)), { usd: 6.18 })).toEqual({ costUsd: 6.18, costStale: undefined });
  expect(costOf(await digest(transcript(cost(134.37), reply)), { usd: 140 })).toEqual({ costUsd: 140, costStale: undefined });
});

test("a running total below a stale exit figure started again from zero: the two add up", async () => {
  const r = costOf(await digest(transcript(reply, cost(512.29), reply)), { usd: 61.92 });
  expect(r.costStale).toBeUndefined();
  expect(r.costUsd).toBeCloseTo(574.21, 2);
});

test("a running total below a current exit figure is an earlier run's: the exit figure stands", async () => {
  expect(costOf(await digest(transcript(reply, cost(10))), { usd: 4 })).toEqual({ costUsd: 10, costStale: undefined });
});

test("elapsed time decides a restart, so the sum holds once the new run passes the old figure", async () => {
  const d = await digest(transcript(reply, cost(512.29, 898_571_520), reply));
  expect(costOf(d, { usd: 600, durationMs: 3_600_000 }).costUsd).toBeCloseTo(1112.29, 2);
  // Carried over: the running time includes the earlier runs.
  expect(costOf(d, { usd: 600, durationMs: 900_000_000 })).toEqual({ costUsd: 600, costStale: undefined });
});
