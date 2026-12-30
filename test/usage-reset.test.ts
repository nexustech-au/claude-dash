// Usage limits criteria 1d to 1f (design/concepts/usage-limits.md): statusline.ts run as Claude Code
// runs it, against a throwaway home folder.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const RESET = 2_000_000_000;
const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b";

function home(sevenDay: object) {
  const h = mkdtempSync(join(tmpdir(), "usage-")), dir = join(h, "Library", "Caches", "session-board");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "usage.json"), JSON.stringify({ capturedAt: Date.now() - 1000, seven_day: { resets_at: RESET, ...sevenDay } }));
  const report = (id: string, usd: number, percent: number, resets = RESET) => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "statusline.ts")], {
      env: { ...process.env, HOME: h },
      stdin: Buffer.from(JSON.stringify({ session_id: id, cost: { total_cost_usd: usd, total_duration_ms: 1 }, rate_limits: { seven_day: { used_percentage: percent, resets_at: resets } } })),
    });
    expect(r.stdout.toString() + r.stderr.toString()).toBe("");
    return JSON.parse(readFileSync(join(dir, "usage.json"), "utf8")).seven_day;
  };
  return report;
}

test("a fall in the same window counts once the session has made a request", () => {
  const report = home({ used_percentage: 90 });
  expect(report(A, 1, 3).used_percentage).toBe(90); // first seen: how old its figure is is not known
  expect(report(A, 1, 3).used_percentage).toBe(90); // no request since
  expect(report(A, 1.1, 3).used_percentage).toBe(3);
});

test("a fall to more than half counts too (seen 30-12-2026: 99 % stuck while usage was 54 %)", () => {
  const report = home({ used_percentage: 99 });
  report(A, 1, 54);
  expect(report(A, 1.1, 54).used_percentage).toBe(54);
});

test("an idle session's figure from before a newer request does not come back", () => {
  const report = home({ used_percentage: 40 });
  report(B, 5, 99);
  report(B, 5.1, 99); // B's request, then A's later one
  report(A, 1, 53);
  expect(report(A, 1.1, 53).used_percentage).toBe(53);
  expect(report(B, 5.1, 99).used_percentage).toBe(53); // B made no request since
});

test("usage rises with the sessions making requests", () => {
  const report = home({ used_percentage: 95 });
  report(A, 1, 92);
  report(A, 1.1, 40);
  expect(report(A, 1.2, 91).used_percentage).toBe(91);
});

test("a session with no known request time only raises a figure that has none either", () => {
  // At 90 % or more every change is written (criterion 1a), so only the merge decides.
  expect(home({ used_percentage: 90 })(A, 1, 95).used_percentage).toBe(95);
  expect(home({ used_percentage: 90, requestAt: Date.now() - 60_000 })(A, 1, 95).used_percentage).toBe(90);
  expect(home({ used_percentage: 90 })(A, 1, 80).used_percentage).toBe(90);
});

test("a figure saved with droppedAt is dated by it", () => {
  const report = home({ used_percentage: 3, droppedAt: Date.now() + 60_000 });
  report(A, 1, 81);
  expect(report(A, 1.1, 81).used_percentage).toBe(3); // A's request is older than the saved figure's
});

test("a later window replaces the saved one and keeps its request time", () => {
  const report = home({ used_percentage: 95 });
  report(A, 1, 3);
  report(A, 1.1, 3);
  const w = report(B, 1, 92, RESET + 604_800);
  expect([w.used_percentage, w.resets_at, w.droppedAt]).toEqual([92, RESET + 604_800, undefined]);
});
