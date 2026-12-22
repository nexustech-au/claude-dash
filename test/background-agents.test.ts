// Transcript digest criterion 9a (design/concepts/transcript-digest.md): background agents launched,
// finished by a task-notification naming the tool use or only the agent, or by their own transcript.
import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, agentRunning } from "../server.ts";

const dir = mkdtempSync(join(tmpdir(), "bg-agents-"));
const rec = (o: object) => JSON.stringify(o);
const launch = (use: string, agent: string, ts: string) => rec({
  type: "user", timestamp: ts, toolUseResult: { status: "async_launched", agentId: agent },
  message: { content: [{ type: "tool_result", tool_use_id: use, content: "Async agent launched successfully." }] },
});
const notify = (inner: string) => rec({ type: "user", timestamp: "2026-12-11T10:05:00Z",
  message: { content: `<task-notification>\n${inner}\n<status>completed</status>\n</task-notification>` } });

test("a notification by tool use or by agent id finishes an agent; the rest are kept with launch times", async () => {
  const p = join(dir, "s1.jsonl");
  writeFileSync(p, [
    launch("toolu_a", "agentA", "2026-12-11T10:00:00Z"),
    launch("toolu_b", "agentB", "2026-12-11T10:01:00Z"),
    launch("toolu_c", "agentC", "2026-12-11T10:02:00Z"),
    notify("<task-id>agentA</task-id>\n<tool-use-id>toolu_a</tool-use-id>"),
    notify("<task-id>agentB</task-id>"),
  ].join("\n"));
  expect((await digest(p)).bgLaunches).toEqual([{ id: "agentC", at: Date.parse("2026-12-11T10:02:00Z") }]);
});

test("an agent whose own transcript ends its turn is finished; one mid-work is running", async () => {
  const p = join(dir, "s2.jsonl");
  writeFileSync(p, "");
  mkdirSync(join(dir, "s2", "subagents"), { recursive: true });
  writeFileSync(join(dir, "s2", "subagents", "agent-done.jsonl"), [
    rec({ type: "user", message: { content: "go" } }),
    rec({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } }),
  ].join("\n"));
  writeFileSync(join(dir, "s2", "subagents", "agent-busy.jsonl"), [
    rec({ type: "assistant", message: { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } }),
    rec({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } }),
  ].join("\n"));
  expect(agentRunning(p, "done")).toBe(false);
  expect(agentRunning(p, "busy")).toBe(true);
  expect(agentRunning(p, "missing")).toBe(true);
});
