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

test("after a fall, an idle session's figure from before it does not come back", () => {
  const report = home({ used_percentage: 90 });
  report(B, 5, 81);
  report(A, 1, 3);
  expect(report(A, 1.1, 3).used_percentage).toBe(3);
  expect(report(B, 5, 81).used_percentage).toBe(3);
});

test("after a fall, usage rises again with the sessions making requests", () => {
  const report = home({ used_percentage: 95 });
  report(A, 1, 92);
  report(A, 1.1, 40);
  expect(report(A, 1.2, 91).used_percentage).toBe(91);
});

test("a small fall is an older figure, not a reset", () => {
  const report = home({ used_percentage: 95 });
  report(A, 1, 90);
  expect(report(A, 1.1, 90).used_percentage).toBe(95);
});

test("a later window replaces a fallen one and starts afresh", () => {
  const report = home({ used_percentage: 95 });
  report(A, 1, 3);
  report(A, 1.1, 3);
  expect(report(B, 1, 92, RESET + 604_800)).toEqual({ used_percentage: 92, resets_at: RESET + 604_800 });
});
