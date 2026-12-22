// Status-line command for Claude Code (design/concepts/usage-limits.md).
// Saves the plan's five-hour and seven-day usage from the status-line input to a
// snapshot the board reads, on a cadence, and saves the session's running cost
// (cost.total_cost_usd) for the cards. Prints nothing. Makes no network request.
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

const DIR = join(homedir(), "Library", "Caches", "session-board");
const SNAPSHOT = join(DIR, "usage.json");
const SEEN = join(DIR, "seen.json");
const COSTS = join(DIR, "cost");
const SESSIONS = join(homedir(), ".claude", "sessions");
const MAX_AGE_MS = 5 * 60_000;
const NEAR_LIMIT = 90;
const MAX_SEEN = 50;

function readJson(path: string): any {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
}

function writeAtomic(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, path);
}

function registryStatus(sessionId: string): string | undefined {
  let best: { status: string; updatedAt: number } | undefined;
  let names: string[] = [];
  try { names = readdirSync(SESSIONS); } catch { return undefined; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const e = readJson(join(SESSIONS, name));
    if (e?.sessionId !== sessionId || typeof e.status !== "string") continue;
    const at = Number(e.updatedAt) || 0;
    if (!best || at > best.updatedAt) best = { status: e.status, updatedAt: at };
  }
  return best?.status;
}

function pct(w: any): number | undefined {
  const v = w?.used_percentage ?? w?.utilization;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

// The reset time in Unix seconds, from a number or an ISO 8601 string; 0 when unknown.
function resetsAt(w: any): number {
  const r = w?.resets_at;
  if (typeof r === "number" && Number.isFinite(r)) return r;
  if (typeof r === "string") { const ms = Date.parse(r); if (Number.isFinite(ms)) return ms / 1000; }
  return 0;
}

// Of two reports of one window, the newer: a later reset is a later window, and within
// one window the percentage only rises. An idle session reports the figures of its own
// last request, which can be hours old, so arrival order says nothing about age.
// The exception is a reset given early: the percentage falls and the reset time stays. A fall
// to under half counts as one when this session has made a request since the saved figure was
// taken (`requestAt`). From then on (`droppedAt`), only sessions that have made a request since
// the fall are believed, or one idle since before it would put the old figure back.
function newer(a: any, b: any, requestAt?: number, savedAt?: number): any {
  if (!a || pct(a) === undefined) return pct(b) === undefined ? undefined : b;
  if (!b || pct(b) === undefined) return a;
  const ra = resetsAt(a), rb = resetsAt(b);
  if (ra !== rb) return rb > ra ? b : a;
  const pa = pct(a) as number, pb = pct(b) as number;
  if (typeof a.droppedAt === "number" && !(requestAt !== undefined && requestAt >= a.droppedAt)) return a;
  if (pb > pa) return typeof a.droppedAt === "number" ? { ...b, droppedAt: a.droppedAt } : b;
  if (pb < pa / 2 && requestAt !== undefined && requestAt > (savedAt ?? 0)) return { ...b, droppedAt: requestAt };
  return a;
}

// The session's cost so far, as Claude Code itself counts it. One small file per session, so
// sessions reporting at the same moment never overwrite each other. Written only when it changes.
// Returns when the session's cost was last seen to rise, which is when it last made a request.
function saveCost(sessionId: string, input: any): number | undefined {
  const usd = input?.cost?.total_cost_usd;
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return undefined;
  const path = join(COSTS, `${sessionId}.json`);
  const ms = input.cost.total_duration_ms;
  const prev = readJson(path);
  const rose = typeof prev?.usd === "number" && usd > prev.usd;
  const requestAt = rose ? Date.now() : typeof prev?.requestAt === "number" ? prev.requestAt : undefined;
  if (prev?.usd === usd && (prev?.durationMs !== undefined || typeof ms !== "number")) return requestAt;
  writeAtomic(path, { usd, at: Date.now(), ...(requestAt !== undefined && { requestAt }),
    ...(typeof ms === "number" && Number.isFinite(ms) && { durationMs: ms }),
    ...(typeof input.version === "string" && { version: input.version }) });
  return requestAt;
}

function main() {
  let input: any;
  try { input = JSON.parse(readFileSync(0, "utf8")); } catch { return; }
  const rl = input?.rate_limits;
  const sessionId = typeof input?.session_id === "string" ? input.session_id : undefined;

  const requestAt = sessionId ? saveCost(sessionId, input) : undefined;

  // Track this session's status, so a turn that has just finished can be seen.
  let finishedTurn = false;
  let busy = false;
  if (sessionId) {
    const status = registryStatus(sessionId);
    if (status) {
      busy = status === "busy";
      const seen: Record<string, { status: string; at: number }> = readJson(SEEN) ?? {};
      const before = seen[sessionId]?.status;
      finishedTurn = before === "busy" && (status === "idle" || status === "waiting" || status === "shell");
      if (before !== status) {
        seen[sessionId] = { status, at: Date.now() };
        const kept = Object.entries(seen).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SEEN);
        writeAtomic(SEEN, Object.fromEntries(kept));
      }
    }
  }

  if (!rl || typeof rl !== "object") return;
  if (pct(rl.five_hour) === undefined && pct(rl.seven_day) === undefined) return;

  const prev = readJson(SNAPSHOT);
  const merge = (k: "five_hour" | "seven_day") => newer(prev?.[k], rl[k], requestAt, prev?.capturedAt);
  const next = { five_hour: merge("five_hour"), seven_day: merge("seven_day") };
  const fell = (["five_hour", "seven_day"] as const).some((k) => next[k]?.droppedAt !== undefined && next[k].droppedAt !== prev?.[k]?.droppedAt);
  const improved = !prev
    || JSON.stringify(prev.five_hour) !== JSON.stringify(next.five_hour)
    || JSON.stringify(prev.seven_day) !== JSON.stringify(next.seven_day);
  // Near the limit, in the new figures or the saved ones, every change is written, including the drop at a reset.
  const nearLimit = Math.max(pct(next.five_hour) ?? 0, pct(next.seven_day) ?? 0, pct(prev?.five_hour) ?? 0, pct(prev?.seven_day) ?? 0) >= NEAR_LIMIT;
  const old = !(typeof prev?.capturedAt === "number") || Date.now() - prev.capturedAt >= MAX_AGE_MS;
  // Only a session that is working, or has just finished, holds current figures, so only
  // it may refresh the snapshot's age without changing a figure.
  const current = busy || finishedTurn;

  if (!prev || (improved && (nearLimit || fell || finishedTurn || old)) || (current && old)) {
    writeAtomic(SNAPSHOT, { capturedAt: Date.now(), ...next });
  }
}

try { main(); } catch { /* never disturb the terminal */ }
