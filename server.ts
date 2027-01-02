// Session board: a read-only, localhost-only dashboard over Claude Code CLI sessions.
// Sources (all local, nothing leaves the machine):
//   ~/.claude/sessions/<pid>.json          live session registry (name, cwd, status)
//   ~/.claude/projects/*/<sessionId>.jsonl transcripts (ai-title, away_summary, last-prompt, cost-state)
// Runs as the LaunchAgent local.session-board (install.sh); open http://127.0.0.1:7377
// The write routes only accept requests from this page. POST /api/sessions/<id>/prompt types a
// reply into a session's Terminal tab (design/concepts/prompt-delivery.md), and
// POST /api/sessions/<id>/close stops a session and closes its window (design/concepts/session-closing.md).
// POST /api/sessions/new starts claude in a new Terminal tab (design/concepts/session-starting.md).
// It also repairs a registry file left with stray characters after its entry (design/concepts/session-discovery.md criterion 7a).
// POST /api/sessions/<id>/permission and /input answer a permission prompt or an MCP server's input
// request that dialog-hook.ts put in the request mailbox (design/concepts/permission-answering.md).

import { readdirSync, readFileSync, statSync, existsSync, openSync, readSync, closeSync, writeFileSync, renameSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { open } from "node:fs/promises";
import { homedir, loadavg, cpus } from "node:os";
import { createHash } from "node:crypto";
import { MARKS, NAMES, assign, rename, store, tabTitle, type Agent } from "./names.ts";
import { REQUESTS_DIR, deliverAnswer, listRequests, validateAnswer, type OpenRequest } from "./requests.ts";
import { BadCursor, StaleCursor, readHistory } from "./history.ts";
import { MAX_ATTACHMENT, prune, save, sniff } from "./attachments.ts";
import { AGENT_RE, offeredRoles, projectOf, roleOf, roleStore, rolesFile } from "./roles.ts";

const HOME = homedir();
const SESSIONS = join(HOME, ".claude", "sessions");
const PROJECTS = join(HOME, ".claude", "projects");
const PORT = Number(process.env.SESSION_BOARD_PORT ?? 7377);
const RECENT_DAYS = Number(process.env.SESSION_BOARD_RECENT_DAYS ?? 7);
const TAB_MARKS = process.env.SESSION_BOARD_TAB_MARKS !== "off";
// Whether local agents may start and resume sessions (configuration criterion 6c).
const AGENT_START = process.env.SESSION_BOARD_AGENT_START !== "off";
// Permission mode for sessions started or resumed from the board. See design/concepts/session-starting.md.
const PERMISSION_FLAGS: Record<string, string[]> = {
  skip: ["--dangerously-skip-permissions"],
  auto: ["--permission-mode", "auto"],
  ask: [],
};
const PERMISSION_MODE = Object.hasOwn(PERMISSION_FLAGS, process.env.SESSION_BOARD_PERMISSION_MODE ?? "")
  ? process.env.SESSION_BOARD_PERMISSION_MODE! : "auto";
// Ticket keys to pick out of prompts and titles. TICKET_PREFIXES comes from .env
// (see .env.example). Unset, any Jira-style key (ABC-123) matches.
const PREFIXES = (process.env.TICKET_PREFIXES ?? "")
  .split(",").map((p) => p.trim()).filter((p) => /^[A-Za-z][A-Za-z0-9]*$/.test(p));
// Ordinary technical writing is full of Jira-shaped strings (SHA-256, UTF-8, RFC-2119), so the
// default pattern skips prefixes known not to be ticket systems. An explicit TICKET_PREFIXES
// names the user's own systems and is trusted as given. See design/concepts/configuration.md.
const NOT_TICKETS = /^(?:SHA|UTF|ISO|RFC|AES|RSA|UTC|GMT|HTTP|TLS|SSL|IPV|CVE|COVID)$/;
const TICKET_RE = PREFIXES.length
  ? new RegExp(`\\b(?:${PREFIXES.join("|")})-?\\d{2,}\\b`, "g")
  : /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
const isTicket = (key: string) =>
  PREFIXES.length > 0 || !NOT_TICKETS.test(key.slice(0, key.indexOf("-")));

type Digest = {
  agentSetting?: string; // the agent the session runs as (project-roles criterion 1)
  title?: string;
  away?: string;
  awayAt?: string;
  lastPrompt?: string;
  lastAssistant?: string;
  lastAt?: string;
  pendingTool?: string;
  costUsd?: number;
  // API calls follow the last cost-state record, so its total is out of date.
  costStale?: boolean;
  // The main thread's last record is the end of a turn (system turn_duration), so it is at the
  // prompt even while the registry says busy for a background agent. Internal; never sent.
  turnEnded?: boolean;
  // The cost-state record's totalDuration, to tell a resumed run that started its count again.
  costDurationMs?: number;
  tickets: string[];
  firstPrompt?: string;
  // The first working directory the transcript records. Internal; sent as cwd for a closed session.
  startCwd?: string;
  // Background agents with no finish notice: agent id and launch time (ms). Read by collect(), which
  // counts those still running; never sent as is.
  bgLaunches?: { id: string; at: number }[];
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .filter((c: any) => c?.type === "text" && typeof c.text === "string")
      .map((c: any) => c.text)
      .join("\n");
  return "";
}

function isNoise(t: string) {
  return !t.trim() || t.startsWith("<") || t.startsWith("Caveat:");
}

// Reads one transcript's records in order. `line` takes the next record and `result` gives the digest
// so far, so a transcript that has grown is carried on from where it was, not read again.
function digester() {
  const d: Digest = { tickets: [] };
  const tickets = new Set<string>();
  let lastToolUse: { id: string; name: string } | undefined;
  let customTitle: string | undefined, aiTitle: string | undefined;
  // Background agents: launched by an Agent call whose result is "async_launched", finished by a
  // task-notification naming the same tool use or, in many, only the agent's id as its task id.
  // See design/concepts/transcript-digest.md.
  const bg = new Map<string, { id: string; at: number }>(), agentUse = new Map<string, string>();

  function line(text: string) {
    if (!text) return;
    let o: any;
    try { o = JSON.parse(text); } catch { return; }
    if (!o || typeof o !== "object") return;
    if (!d.startCwd && typeof o.cwd === "string") d.startCwd = o.cwd;
    if (o.isSidechain) return;
    switch (o.type) {
      // A title given with /rename beats the generated one. See design/concepts/transcript-digest.md.
      case "custom-title": if (o.customTitle) customTitle = o.customTitle; break;
      case "ai-title": aiTitle = o.aiTitle; break;
      case "last-prompt": d.lastPrompt = o.lastPrompt; break;
      case "agent-setting": if (typeof o.agentSetting === "string") d.agentSetting = o.agentSetting; break;
      // Written when a session exits (and on some versions at other times), so a live session's
      // record is often from an earlier run. See design/concepts/transcript-digest.md criterion 3.
      case "cost-state":
        if (typeof o.totalCostUSD === "number") {
          d.costUsd = o.totalCostUSD; d.costStale = false;
          d.costDurationMs = typeof o.totalDuration === "number" ? o.totalDuration : undefined;
        }
        break;
      case "system":
        if (o.subtype === "away_summary") { d.away = o.content; d.awayAt = o.timestamp; }
        if (o.subtype === "turn_duration") d.turnEnded = true;
        break;
      case "user": {
        d.turnEnded = false;
        if (o.timestamp) d.lastAt = o.timestamp;
        const c = o.message?.content;
        if (Array.isArray(c) && lastToolUse && c.some((x: any) => x?.type === "tool_result" && x.tool_use_id === lastToolUse!.id))
          lastToolUse = undefined;
        if (o.toolUseResult?.status === "async_launched" && Array.isArray(c))
          for (const x of c) if (x?.type === "tool_result" && x.tool_use_id) {
            const id = String(o.toolUseResult.agentId ?? "");
            bg.set(x.tool_use_id, { id, at: Date.parse(o.timestamp) || 0 });
            if (id) agentUse.set(id, x.tool_use_id);
          }
        const t = textOf(c);
        for (const [n] of t.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
          const use = n.match(/<tool-use-id>([^<]+)</)?.[1] ?? agentUse.get(n.match(/<task-id>([^<]+)</)?.[1] ?? "");
          if (use) bg.delete(use);
        }
        if (!o.isMeta && !isNoise(t)) {
          if (!d.firstPrompt) d.firstPrompt = t.slice(0, 300);
          for (const m of t.match(TICKET_RE) ?? []) if (isTicket(m)) { tickets.delete(m); tickets.add(m); }
        }
        break;
      }
      case "assistant": {
        d.turnEnded = false;
        if (o.timestamp) d.lastAt = o.timestamp;
        if (d.costUsd !== undefined && o.message?.usage) d.costStale = true;
        const c = o.message?.content;
        const t = textOf(c);
        if (t.trim()) d.lastAssistant = t;
        if (Array.isArray(c)) {
          const tu = [...c].reverse().find((x: any) => x?.type === "tool_use");
          if (tu) lastToolUse = { id: tu.id, name: tu.name };
        }
        break;
      }
    }
  }

  function result(): Digest {
    const out: Digest = { ...d }, keys = new Set(tickets);
    if (customTitle ?? aiTitle) out.title = customTitle ?? aiTitle;
    if (out.title) for (const m of out.title.match(TICKET_RE) ?? []) if (isTicket(m)) { keys.delete(m); keys.add(m); }
    out.pendingTool = lastToolUse?.name;
    if (bg.size) out.bgLaunches = [...bg.values()];
    out.tickets = [...keys].reverse().slice(0, 4); // most recently mentioned first
    return out;
  }
  return { line, result };
}

// Transcripts are read in chunks, giving way to other work after each, so the server goes on
// answering while it reads hundreds of megabytes. Each is read once, then only what is appended.
// See design/concepts/transcript-digest.md criteria 10 to 10c.
const CHUNK = 1024 * 1024;
const TAIL = 64;
type Reading = {
  parser: ReturnType<typeof digester>;
  ino: number;
  offset: number; // bytes taken in, always up to the end of a line
  tail: Buffer;   // the last bytes before offset, to tell an append from a rewrite
  key?: string;   // size and time when last read to the end
  digest?: Digest;
  running?: Promise<Digest>;
};
const readings = new Map<string, Reading>();
const isJson = (t: string) => { try { JSON.parse(t); return true; } catch { return false; } };
const giveWay = () => new Promise<void>((r) => setImmediate(r));

// The digest as last read, even if the transcript has changed since; undefined before the first read.
const lastDigest = (path: string) => readings.get(path)?.digest;

async function digest(path: string): Promise<Digest> {
  const st = statSync(path);
  const r = readings.get(path);
  // Joining a read in progress could miss what was appended after it began, so check again after it.
  if (r?.running) { await r.running; return digest(path); }
  if (r?.digest && r.ino === st.ino && r.key === `${st.size}:${st.mtimeMs}`) return r.digest;
  const reading: Reading = r ?? { parser: digester(), ino: st.ino, offset: 0, tail: Buffer.alloc(0) };
  readings.set(path, reading);
  reading.running = readOn(path, reading);
  try { return await reading.running; } finally { reading.running = undefined; }
}

async function readOn(path: string, r: Reading): Promise<Digest> {
  const fh = await open(path, "r");
  try {
    const st = await fh.stat();
    const before = Buffer.alloc(r.tail.length);
    if (r.tail.length && st.size >= r.offset) await fh.read(before, 0, before.length, r.offset - before.length);
    if (st.ino !== r.ino || st.size < r.offset || !before.equals(r.tail))
      Object.assign(r, { parser: digester(), ino: st.ino, offset: 0, tail: Buffer.alloc(0) });
    let part: Buffer[] = [], at = r.offset;
    while (at < st.size) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, st.size - at));
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      if (!bytesRead) break;
      at += bytesRead;
      const got = buf.subarray(0, bytesRead), end = got.lastIndexOf(10) + 1;
      // A line longer than a chunk, or one still being written, waits for its end.
      if (!end) { part.push(got); continue; }
      const lines = Buffer.concat([...part, got.subarray(0, end)]);
      part = end < got.length ? [got.subarray(end)] : [];
      for (const line of lines.toString("utf8").split("\n")) r.parser.line(line);
      r.offset += lines.length;
      r.tail = Buffer.from(lines.subarray(-TAIL));
      await giveWay();
    }
    // A last line with no line break yet is taken in once it is a whole record.
    const last = Buffer.concat(part);
    if (last.length && isJson(last.toString("utf8"))) {
      r.parser.line(last.toString("utf8"));
      r.offset += last.length;
      r.tail = Buffer.from(last.subarray(-TAIL));
    }
    r.key = `${st.size}:${st.mtimeMs}`;
    return (r.digest = r.parser.result());
  } finally { await fh.close(); }
}

// Whether a background agent is still at work, from its own transcript
// (<session>/subagents/agent-<id>.jsonl): finished once its last message is an assistant message
// that ended its turn. One not written to for 2 hours is taken as gone. With no transcript, the
// launch alone counts. See design/concepts/transcript-digest.md.
const AGENT_QUIET_MS = 2 * 3_600_000;
const agentCache = new Map<string, { key: string; running: boolean }>();
function agentRunning(transcript: string, agentId: string): boolean {
  const p = join(transcript.slice(0, -6), "subagents", `agent-${agentId}.jsonl`);
  let st;
  try { st = statSync(p); } catch { return true; }
  if (Date.now() - st.mtimeMs > AGENT_QUIET_MS) return false;
  const key = `${st.size}:${st.mtimeMs}`, hit = agentCache.get(p);
  if (hit?.key === key) return hit.running;
  const n = Math.min(st.size, 256 * 1024), buf = Buffer.alloc(n), fd = openSync(p, "r");
  try { readSync(fd, buf, 0, n, st.size - n); } finally { closeSync(fd); }
  let running = true;
  for (const line of buf.toString("utf8").split("\n").reverse()) {
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== "assistant" && o.type !== "user") continue;
    running = !(o.type === "assistant" && o.message?.stop_reason === "end_turn");
    break;
  }
  agentCache.set(p, { key, running });
  return running;
}

function findTranscript(sessionId: string): string | undefined {
  for (const dir of readdirSync(PROJECTS)) {
    const p = join(PROJECTS, dir, `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
}

// True when a tty's processes, one command per line from ps, are only login and a shell.
const SHELLS = new Set(["login", "zsh", "bash", "sh", "fish"]);
const onlyShell = (ps: string) =>
  ps.split("\n").map((c) => c.trim().replace(/^-/, "").replace(/^.*\//, "")).filter(Boolean).every((c) => SHELLS.has(c));

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// What ps knows about each pid, from one call: when the process really started, and its
// command. A pid ps says nothing about is absent from the map.
type ProcInfo = { start?: number; comm?: string };
async function procInfo(pids: number[]): Promise<Map<number, ProcInfo>> {
  const out = new Map<number, ProcInfo>();
  if (!pids.length) return out;
  // Not spawnSync: on an overloaded machine starting ps can take seconds, and nothing else would be answered.
  const { out: ps } = await run(["ps", "-o", "pid=,etime=,comm=", "-p", pids.join(",")]);
  const now = Date.now() / 1000;
  for (const line of ps.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\S.*)$/);
    if (!m) continue;
    const el = elapsedSeconds(m[2]);
    out.set(Number(m[1]), { start: el === undefined ? undefined : now - el, comm: m[3].trim() });
  }
  return out;
}

// ps reports elapsed time as [[dd-]hh:]mm:ss.
function elapsedSeconds(etime: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (!m) return;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

// The registry records procStart in UTC, e.g. "Fri Oct 23 13:02:22 2026".
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function parseProcStart(v: unknown): number | undefined {
  if (typeof v !== "string") return;
  const m = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(v.trim());
  if (!m) return;
  const mon = MONTHS.indexOf(m[1]);
  if (mon < 0) return;
  return Date.UTC(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) / 1000;
}

// Signal 0 only proves that some process the user may signal holds the pid. A registry file left
// by a session that did not exit cleanly keeps its pid, the system reuses it, and the dead
// session reads as live: an entry from September held a pid belonging to Terminal.app.
// Identity is checked against the process start time the registry recorded, which is exact and
// independent of the process's name. The name cannot carry this: Claude Code rewrites it, so a
// background job reports "claude bg-spare" and ucomm reports the version string, and requiring
// the name to be "claude" hid real sessions. The name is only a fallback for an entry with no
// usable procStart, and when neither can be determined the session is kept -- hiding a live
// session loses the tab the dashboard exists to find, while showing a dead one costs a glance.
const SAME_PROCESS_TOLERANCE_S = 5;
function isSameProcess(s: any, info: ProcInfo | undefined): boolean {
  if (!info) return true;
  const recorded = parseProcStart(s?.procStart);
  if (recorded !== undefined && info.start !== undefined)
    return Math.abs(info.start - recorded) <= SAME_PROCESS_TOLERANCE_S;
  if (info.comm) return basename(info.comm.split(/\s+/)[0]) === "claude";
  return true;
}

// A registry file that does not parse (design/concepts/session-discovery.md criteria 7 to 7c).
// When the disk fills, Claude Code can rewrite a file with shorter text and leave the end of the
// old text after it: a complete entry followed by stray characters. That is repaired. Anything
// else is reported, not guessed at, so the user can have an agent look at it.
const SETTLE_MS = 2000;
type Unreadable = { file: string; pid: number; error: string };
let unreadable: Unreadable[] = [];

// The complete entry at the start of `text` and what follows it, or undefined when the text
// does not begin with one.
function leadingEntry(text: string): { entry: any; rest: string } | undefined {
  for (let i = text.indexOf("}"); i !== -1; i = text.indexOf("}", i + 1)) {
    let entry: any;
    try { entry = JSON.parse(text.slice(0, i + 1)); } catch { continue; }
    const ok = entry && typeof entry === "object" && !Array.isArray(entry)
      && Number.isInteger(entry.pid) && typeof entry.sessionId === "string";
    return ok ? { entry, rest: text.slice(i + 1) } : undefined;
  }
  return undefined;
}

// Classifies one registry file's text. `pidFromName` is the number its file name starts with.
function readRegistryText(text: string, pidFromName: number):
  { entry: any; repair?: false } | { entry: any; repair: true; stray: number } | { error: string } {
  try { return { entry: JSON.parse(text) }; } catch (e) {
    const lead = leadingEntry(text);
    if (lead && lead.rest.trim() && lead.entry.pid === pidFromName) return { entry: lead.entry, repair: true, stray: lead.rest.length };
    return { error: (e as Error).message };
  }
}

// Rewrites the file as the entry alone, unless something has written to it since it was read.
// The temporary name does not end in .json, so a reader of the directory never picks it up.
function repairRegistry(path: string, text: string, entry: any): boolean {
  try {
    if (readFileSync(path, "utf8") !== text) return false;
    const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.repair`);
    writeFileSync(tmp, JSON.stringify(entry));
    renameSync(tmp, path);
    return true;
  } catch { return false; }
}

function registryEntries(): any[] {
  const out: any[] = [];
  const bad: Unreadable[] = [];
  for (const f of readdirSync(SESSIONS).filter((f) => f.endsWith(".json"))) {
    const path = join(SESSIONS, f);
    let text: string;
    try { text = readFileSync(path, "utf8"); } catch { continue; }
    const pid = Number(f.slice(0, -5));
    const r = readRegistryText(text, pid);
    if ("entry" in r && !r.repair) { out.push(r.entry); continue; }
    // A file being written can be caught half done, so only a settled file is judged.
    let settled = false;
    try { settled = Date.now() - statSync(path).mtimeMs >= SETTLE_MS; } catch {}
    if (!settled) continue;
    if ("entry" in r) {
      out.push(r.entry);
      if (repairRegistry(path, text, r.entry)) console.log(`repaired ${path}: removed ${r.stray} stray characters after the entry`);
    } else if (Number.isInteger(pid) && alive(pid)) {
      // The file of a process that has ended hides no session, so it is not reported.
      bad.push({ file: path, pid, error: r.error });
    }
  }
  unreadable = bad;
  return out;
}

// The live sessions, one entry per session id. `claude --resume` starts a new process for an
// existing session id, so a session can have two registry entries and both can be live; the
// later startedAt is the process running now. The dashboard keys cards by session id, so
// returning both would collapse them into one card and hide a session.
async function liveEntries(): Promise<any[]> {
  const running = registryEntries().filter((s) => s?.sessionId && s.pid && alive(s.pid));
  const procs = await procInfo(running.map((s) => s.pid));
  const newest = new Map<string, any>();
  for (const s of running) {
    if (!isSameProcess(s, procs.get(s.pid))) continue;
    const prev = newest.get(s.sessionId);
    if (!prev || (s.startedAt ?? 0) > (prev.startedAt ?? 0)) newest.set(s.sessionId, s);
  }
  return [...newest.values()];
}

export function attention(status: string, d: Digest, live: boolean, asking = false): string {
  if (!live) return "closed";
  // An open permission or input request; the input hook keeps the status `busy` while it waits
  // (attention-classification criterion 2d).
  if (asking) return "asked you";
  // Claude Code 2.1.327+ records a dialog that needs you (a question, some permission prompts) as `waiting`.
  if (status === "waiting") return "asked you";
  if (status === "busy") return "working";
  return asksYou(d.lastAssistant) ? "asked you" : "idle";
}

// Replies that need you often end with a statement, so read the whole last paragraph for a
// question or a request phrase. See design/concepts/attention-classification.md, criteria 3 and 3a.
const QUESTION_RE = /\?["'`)\]*_]{0,3}(\s|$)/;
const REQUEST_RE = new RegExp([
  "let me know", "shall i", "should i", "do you want", "would you like", "want me to",
  "your approval", "your go-ahead", "your call", "your decision", "your confirmation",
  "waiting on you", "waiting for you", "waiting for your", "needs your", "need your", "once you",
  "please confirm", "please approve", "please review", "please check", "please run",
].map(p => `\\b${p}\\b`).join("|") + "|`!", "i");

function lastParagraph(text = "") {
  const t = text.trim();
  return t.slice(t.lastIndexOf("\n\n") + 1).slice(-600);
}

function asksYou(text?: string) {
  const p = lastParagraph(text);
  return QUESTION_RE.test(p) || REQUEST_RE.test(p);
}

// Claude Code versions the board is checked against (design/README.md, "Supported Claude Code
// versions"). `min` is the oldest version the board is verified on and `tested` the newest; questions
// are answered from `questions`, the first version whose registry says a session is waiting on one.
// A newer version than `tested` is not refused: the board reads it as the newest layout it knows, and
// says so on the card, because Claude Code updates itself and refusing would leave sessions blind.
export const SUPPORTED = { min: "2.1.220", questions: "2.1.327", tested: "2.1.345" } as const;
export function cmpVersion(a: string, b: string) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
// "older" or "newer" when outside the supported range, undefined inside it or when unknown.
export function support(version: unknown): "older" | "newer" | undefined {
  if (typeof version !== "string" || !/^\d+(\.\d+)*$/.test(version)) return;
  if (cmpVersion(version, SUPPORTED.min) < 0) return "older";
  if (cmpVersion(version, SUPPORTED.tested) > 0) return "newer";
}

// The running cost statusline.ts saved for a session, from Claude Code's status-line input.
const COSTS = join(HOME, "Library", "Caches", "session-board", "cost");
type RunningCost = { usd: number; durationMs?: number };
function statusCost(sessionId: string): RunningCost | undefined {
  try {
    const o = JSON.parse(readFileSync(join(COSTS, `${sessionId}.json`), "utf8"));
    if (typeof o?.usd !== "number" || !Number.isFinite(o.usd) || o.usd < 0) return undefined;
    return { usd: o.usd, ...(typeof o.durationMs === "number" && { durationMs: o.durationMs }) };
  } catch { return undefined; }
}
// A session's cost from its two sources (transcript-digest criterion 3a). On resume, the status
// line's running total either carries the earlier runs (cost and elapsed time restored together) or
// starts again from zero. A running elapsed time below the exit record's says it started again, so
// the two add up; without times, a running cost below the exit figure says the same. A stale
// transcript figure alone is shown as "at least"; a stale zero says nothing and is dropped.
function costOf(d: Digest, running: RunningCost | undefined): { costUsd?: number; costStale?: boolean } {
  const none = { costUsd: undefined, costStale: undefined };
  if (running) {
    if (d.costUsd === undefined) return { costUsd: running.usd, costStale: undefined };
    const restarted = running.durationMs !== undefined && d.costDurationMs !== undefined
      ? running.durationMs < d.costDurationMs
      : running.usd < d.costUsd;
    if (d.costStale && restarted) return { costUsd: d.costUsd + running.usd, costStale: undefined };
    if (running.usd >= d.costUsd) return { costUsd: running.usd, costStale: undefined };
  }
  if (d.costUsd === undefined || (d.costStale && d.costUsd === 0)) return none;
  return { costUsd: d.costUsd, costStale: d.costStale || undefined };
}

// Whether a live session can take a reply now, and a key for what it was showing. Claude Code keeps
// the registry status `busy` while a background agent runs, even once the main thread has ended
// its turn and is at the prompt; then the transcript decides (attention-classification 2c,
// prompt-delivery 10c). The key changes whenever the main thread records anything, so a reply
// written to one prompt is never typed into a later one (prompt-delivery 14).
function promptReady(status: string, d: Digest, agents: number) {
  const besideAgents = status === "busy" && d.turnEnded === true && agents > 0;
  return { besideAgents, ready: AT_PROMPT.has(status) || besideAgents };
}
function promptStateFrom(s: any, tp: string | undefined, d: Digest) {
  // Agents launched before this process started died with the earlier process.
  const agents = tp ? (d.bgLaunches ?? []).filter((a) => a.at >= (s.startedAt ?? 0) && agentRunning(tp, a.id)).length : 0;
  return { tp, d, agents, ...promptReady(s.status, d, agents), key: `${s.pid}:${d.lastAt ?? ""}` };
}
async function promptState(s: any) {
  const tp = findTranscript(s.sessionId);
  return promptStateFrom(s, tp, tp ? await digest(tp) : { tickets: [] });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// How long one /api/sessions request waits for transcripts. What is still unread is sent as
// loading, and is there on a later request (design/concepts/session-discovery.md criterion 13).
const WAIT_MS = 2000;
// Digest fields used only here.
const INTERNAL = { costDurationMs: undefined, turnEnded: undefined, bgLaunches: undefined, startCwd: undefined };

// Closed sessions' transcripts, read one after another so the live ones come first.
let closedQueue: string[] = [];
let closedRead: Promise<void> | undefined;
function readClosed(paths: string[]): Promise<void> {
  closedQueue = paths;
  return closedRead ??= (async () => {
    try { for (let p; (p = closedQueue.shift()); ) try { await digest(p); } catch {} } finally { closedRead = undefined; }
  })();
}

// ---- Permission answering (design/concepts/permission-answering.md) ----
// The open requests in the mailbox, oldest first. A request is open while the hook that wrote it
// is running: its pid is alive and started when the hook said it did (criteria 9 and 10).
const HOOK_START_TOLERANCE_MS = 5000;
async function openRequests(): Promise<OpenRequest[]> {
  const all = listRequests(REQUESTS_DIR, () => true);
  if (!all.length) return [];
  const procs = await procInfo([...new Set(all.map((r) => r.hookPid))]);
  return listRequests(REQUESTS_DIR, (pid, start) => {
    const p = procs.get(pid);
    return alive(pid) && !!p && p.start !== undefined && Math.abs(p.start * 1000 - start) <= HOOK_START_TOLERANCE_MS;
  });
}
// What the card shows of a request: the hook's own fields stay in the mailbox.
function requestView(r: OpenRequest) {
  return r.kind === "permission"
    ? { request: r.id, at: r.at, tool: r.tool, ...(r.mcpServer && { mcpServer: r.mcpServer }), input: r.input, always: r.always }
    : { request: r.id, at: r.at, server: r.server, message: r.message, fields: r.fields, until: r.until };
}

// What a waiting session gets when the board shows it nothing to answer
// (question-answering criterion 1c, http-api criterion 7e).
export function unansweredFlags(raw: any, has: { menu?: boolean; permission?: boolean; inputRequest?: boolean }) {
  if (raw?.status !== "waiting" || has.menu || has.permission || has.inputRequest) return {};
  return raw.waitingFor === "input needed" ? { menuUnread: true } : { unanswerable: true };
}

async function requestRoute(req: Request, id: string, kind: OpenRequest["kind"]) {
  const b = await writeGuard(req);
  if (b instanceof Response) return b;
  if (typeof b.request !== "string" || (kind === "permission"
      ? typeof b.decision !== "string" || (b.message !== undefined && typeof b.message !== "string")
      : typeof b.action !== "string" || (b.content !== undefined && (typeof b.content !== "object" || b.content === null || Array.isArray(b.content)))))
    return fail(400, kind === "permission"
      ? "expected {\"request\", \"decision\": \"allow\" | \"always\" | \"deny\", \"message\"?}"
      : "expected {\"request\", \"action\": \"accept\" | \"decline\" | \"cancel\" | \"terminal\", \"content\"?}");
  const s = await liveSession(id);
  if (!s) return fail(404, "no running session with that id");
  const r = (await openRequests()).find((x) => x.id === b.request && x.sessionId === id && x.kind === kind);
  if (!r) return fail(409, "that request is no longer open: it was answered in the terminal, or its hook ended");
  const answer = validateAnswer(r, b);
  if (typeof answer === "string") return fail(400, answer);
  if (!(await deliverAnswer(REQUESTS_DIR, r, answer))) return fail(504, "the session did not take the answer within 5 seconds; nothing was answered");
  return Response.json({ ok: true });
}

// ---- Start-up prompts (design/concepts/session-discovery.md criteria 14 and 14a) ----
// A session at the folder-trust or MCP-server prompt has written <pid>.<hash>.key but not <pid>.json.
export function startingCandidates(names: string[]): number[] {
  const json = new Set(names.filter((f) => /^\d+\.json$/.test(f)).map((f) => Number(f.slice(0, -5))));
  const out = new Set<number>();
  for (const f of names) {
    const m = /^(\d+)\.[^.]+\.key$/.exec(f);
    if (m && !json.has(Number(m[1]))) out.add(Number(m[1]));
  }
  return [...out];
}
const STARTING_AFTER_S = 5;
async function startingSessions() {
  let names: string[];
  try { names = readdirSync(SESSIONS); } catch { return []; }
  const pids = startingCandidates(names).filter(alive);
  if (!pids.length) return [];
  const procs = await procInfo(pids);
  const { out: ps } = await run(["ps", "-o", "pid=,tty=,command=", "-p", pids.join(",")]);
  const detail = new Map<number, { tty: string; command: string }>();
  for (const line of ps.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.*)$/);
    if (m) detail.set(Number(m[1]), { tty: m[2], command: m[3] });
  }
  const out: any[] = [];
  for (const pid of pids) {
    const info = procs.get(pid), d = detail.get(pid);
    if (!info || !d || d.tty.startsWith("?") || info.start === undefined) continue;
    if (Date.now() / 1000 - info.start <= STARTING_AFTER_S) continue;
    if (/(^|\s)(-p|--print)(\s|$)/.test(d.command)) continue;
    const key = names.find((f) => f.startsWith(`${pid}.`) && f.endsWith(".key"))!;
    let entry: any = {};
    try { entry = JSON.parse(readFileSync(join(SESSIONS, key), "utf8")); } catch {}
    if (!isSameProcess(entry, { start: info.start, comm: d.command })) continue;
    const { out: lsof } = await run(["lsof", "-a", "-d", "cwd", "-Fn", "-p", String(pid)]);
    const cwd = lsof.split("\n").find((l) => l.startsWith("n"))?.slice(1) ?? "";
    out.push({ pid, cwd, repo: cwd ? basename(cwd) : "", startedAt: new Date(info.start * 1000).toISOString() });
  }
  return out;
}

async function collect() {
  const deadline = sleep(WAIT_MS);
  const [entries, requests, starting] = await Promise.all([liveEntries(), openRequests(), startingSessions()]);
  const running = entries.map((s) => ({ s, tp: findTranscript(s.sessionId) }));
  await Promise.race([Promise.allSettled(running.map(async ({ tp }) => { if (tp) await digest(tp); })), deadline]);
  const live: any[] = [];
  const liveIds = new Set<string>();
  let unread = 0;
  for (const { s, tp } of running) {
    const known = tp ? lastDigest(tp) : undefined;
    const loading = !!tp && !known;
    if (loading) unread++;
    const { d, agents, besideAgents, ready, key } = promptStateFrom(s, tp, known ?? { tickets: [] });
    // Not repliable until read: what the session is showing is not known yet.
    const canReply = ready && !loading;
    liveIds.add(s.sessionId);
    const permission = requests.find((r) => r.sessionId === s.sessionId && r.kind === "permission");
    const inputRequest = requests.find((r) => r.sessionId === s.sessionId && r.kind === "input");
    const { project } = await projectOf(s.cwd, gitCommonDir), role = roleOf(d.agentSetting);
    live.push({
      live: true, name: s.name, pid: s.pid, kind: s.kind, status: s.status,
      cwd: s.cwd, repo: basename(s.cwd), sessionId: s.sessionId,
      startedAt: s.startedAt, statusSince: s.statusUpdatedAt,
      waitingFor: typeof s.waitingFor === "string" ? s.waitingFor : undefined,
      attention: attention(besideAgents ? "idle" : s.status, d, true, !!(permission || inputRequest)),
      ...(permission && { permission: requestView(permission) }),
      ...(inputRequest && { inputRequest: requestView(inputRequest) }),
      ...(loading && { loading }),
      // Owned by prompt delivery, not inferred from the label. See design/concepts/prompt-delivery.md.
      canReply,
      ...(canReply && { replyKey: key }),
      mark: agentOf(s.sessionId)?.mark, agent: agentOf(s.sessionId)?.name,
      project, ...(role && { role, roleAgent: d.agentSetting }),
      ...(roleNameTaken.has(s.sessionId) && { roleNameTaken: roleNameTaken.get(s.sessionId) }),
      ...(typeof s.version === "string" && { version: s.version, support: support(s.version) }),
      ...d,
      ...costOf(d, statusCost(s.sessionId)), ...INTERNAL,
      backgroundAgents: agents,
    });
  }

  // Recently closed sessions, so a closed tab is never a lost job.
  const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
  const recent: { id: string; p: string; dir: string; mtimeMs: number }[] = [];
  for (const dir of readdirSync(PROJECTS)) {
    const full = join(PROJECTS, dir);
    let files: string[];
    try { files = readdirSync(full).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const id = f.slice(0, -6);
      if (liveIds.has(id)) continue;
      const p = join(full, f);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.mtimeMs < cutoff || st.size < 2000) continue;
      recent.push({ id, p, dir, mtimeMs: st.mtimeMs });
    }
  }
  recent.sort((a, b) => b.mtimeMs - a.mtimeMs);
  closedOnBoard = new Set(recent.map((r) => r.id));
  await Promise.race([readClosed(recent.map((r) => r.p)), deadline]);
  const closed: any[] = [];
  for (const { id, p, dir, mtimeMs } of recent) {
    const d = lastDigest(p);
    if (!d) { unread++; continue; }
    if (!d.title && !d.firstPrompt) continue;
    const cwd = d.startCwd ?? "";
    closed.push({
      live: false, sessionId: id, cwd, repo: cwd ? basename(cwd) : dir,
      attention: "closed", lastAt: d.lastAt ?? new Date(mtimeMs).toISOString(), ...d, ...costOf(d, statusCost(id)), ...INTERNAL,
    });
  }
  closed.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  return { generatedAt: new Date().toISOString(), live, closed, starting, unread, unreadable, permissionMode: PERMISSION_MODE, usage: readUsage() };
}

// The closed sessions the board lists, from the last /api/sessions, so history reads only those.
let closedOnBoard: Set<string> | undefined;

// ---- Conversation history (design/concepts/conversation-history.md, http-api criterion 7h) ----
async function historyRoute(url: URL, id: string) {
  if (!(await liveSession(id))) {
    if (!closedOnBoard) await collect();
    if (!closedOnBoard?.has(id)) return fail(404, "no session with that id on the board");
  }
  const tp = findTranscript(id);
  if (!tp) return fail(404, "the session has no transcript");
  const before = url.searchParams.get("before") ?? undefined, after = url.searchParams.get("after") ?? undefined;
  try {
    return Response.json(await readHistory(tp, { before, after }, giveWay));
  } catch (e) {
    if (e instanceof StaleCursor) return Response.json({ ok: false, error: e.message, stale: true }, { status: 409 });
    if (e instanceof BadCursor) return fail(400, e.message);
    throw e;
  }
}

// The roles a directory's project offers, for the new-session form (http-api 7i, project-roles 7).
async function rolesRoute(url: URL) {
  const raw = (url.searchParams.get("cwd") ?? "").trim().replace(/^~(?=\/|$)/, HOME);
  if (!raw.startsWith("/") || raw.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(raw) || !isDirectory(raw)) return fail(400, "cwd must be an existing absolute directory");
  const { project, root } = await projectOf(raw, gitCommonDir);
  return Response.json({ project, roles: offeredRoles(root, ROLE_PLUGINS) });
}

// Usage limits (design/concepts/usage-limits.md): the snapshot statusline.ts writes.
const USAGE_SNAPSHOT = join(HOME, "Library", "Caches", "session-board", "usage.json");

function usageWindow(w: any): { percent: number; resetsAt?: string } | undefined {
  const v = w?.used_percentage ?? w?.utilization;
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const r = w.resets_at;
  const at = typeof r === "number" ? new Date(r * 1000) : typeof r === "string" ? new Date(r) : undefined;
  const out: { percent: number; resetsAt?: string } = { percent: Math.min(100, Math.max(0, v)) };
  if (at && !isNaN(at.getTime())) out.resetsAt = at.toISOString();
  return out;
}

function readUsage() {
  let snap: any;
  try { snap = JSON.parse(readFileSync(USAGE_SNAPSHOT, "utf8")); } catch { return null; }
  const fiveHour = usageWindow(snap?.five_hour);
  const sevenDay = usageWindow(snap?.seven_day);
  if (!fiveHour && !sevenDay || typeof snap.capturedAt !== "number") return null;
  return { capturedAt: new Date(snap.capturedAt).toISOString(), ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) };
}

// ---- Tab marking (design/concepts/tab-marking.md) ----
// Each live session gets a coloured marker, kept at the start of its Terminal tab's title so a
// card can be matched to its tab. Claude Code replaces the title when a turn starts and ends,
// which removes the marker, so this puts it back every 5 seconds.
// The name that goes with it is in design/concepts/agent-names.md.
const names = store(join(HOME, "Library", "Application Support", "session-board", "names.json"));
const marked = new Set<string>(); // the live sessions that have a marker and a name
const agentOf = (id: string) => (marked.has(id) ? names.read()[id] : undefined);
const leadingMark = (title: string) => MARKS.find((m) => title.startsWith(m));

// ---- Project roles (design/concepts/project-roles.md) ----
const ROLE_PLUGINS = (process.env.ROLE_PLUGINS ?? "").split(",").map((p) => p.trim()).filter((p) => /^[A-Za-z0-9._-]+$/.test(p));
const roleNames = roleStore(join(HOME, "Library", "Application Support", "session-board", "role-names.json"));
const roleNameTaken = new Map<string, string>(); // session id -> the name of the session holding its role's name
async function gitCommonDir(cwd: string) {
  const r = await run(["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.code === 0 && r.out ? r.out : undefined;
}
// A live session's project and role, when it has one.
async function roleFor(s: any) {
  const tp = findTranscript(s.sessionId), role = roleOf(tp ? lastDigest(tp)?.agentSetting : undefined);
  if (!role || !s.cwd) return undefined;
  const { project, root } = await projectOf(s.cwd, gitCommonDir);
  return { project, root, role, want: rolesFile(root, MARKS)[role] ?? roleNames.read()[`${project}/${role}`] };
}

// The tty of each live session that has one, as sessionId -> /dev/ttysNNN.
async function liveTtys(given?: any[]) {
  const live = given ?? await liveEntries();
  const ttys = new Map<string, string>();
  if (!live.length) return ttys;
  const ps = (await run(["ps", "-o", "pid=,tty=", "-p", live.map((s) => s.pid).join(",")])).out;
  const byPid = new Map(ps.split("\n").map((l) => l.trim().split(/\s+/)).map(([p, t]) => [Number(p), t]));
  for (const s of live) { const t = byPid.get(s.pid); if (t && !t.startsWith("?")) ttys.set(s.sessionId, `/dev/${t}`); }
  return ttys;
}

async function markTabs() {
  const live = await liveEntries();
  const ids = new Set(live.map((s) => s.sessionId));
  for (const id of marked) if (!ids.has(id)) marked.delete(id);
  if (!live.length) return;
  const ttys = await liveTtys(live);
  // When Terminal cannot be controlled the sessions still have their markers and names on the board.
  const r = await run(["osascript", SCRIPT, "titles"]);
  const titles = new Map<string, string>(); // tty -> custom title
  if (r.code === 0) for (const line of r.out.split("\n")) { const i = line.indexOf("\t"); if (i > 0) titles.set(line.slice(0, i), line.slice(i + 1)); }
  const agents = names.read();
  // Oldest first, so a burst of new sessions is marked in the order they started.
  const inTabs = live.filter((s) => ttys.has(s.sessionId)).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  // A session in a role takes its role's marker, and after assign its name, unless another open
  // session holds them (project-roles criteria 3 and 4, agent-names 7a).
  const roles = new Map<string, NonNullable<Awaited<ReturnType<typeof roleFor>>>>();
  for (const s of inTabs) { const r = await roleFor(s); if (r) roles.set(s.sessionId, r); }
  const holder = (id: string, f: (a: Agent) => boolean) => inTabs.find((o) => o.sessionId !== id && agents[o.sessionId] && f(agents[o.sessionId]))?.sessionId;
  let changed = false;
  for (const [id, r] of roles) {
    const a = agents[id], mark = r.want?.mark;
    if (!mark || a?.roleMark === mark) continue;
    const by = holder(id, (o) => o.mark === mark);
    if (by) { roleNameTaken.set(id, agents[by].name); continue; }
    agents[id] = { ...(a ?? { name: NAMES[mark], seenAt: Date.now() }), mark, roleMark: mark };
    changed = true;
  }
  changed = assign(agents, inTabs.map((s) => ({ id: s.sessionId, titleMark: leadingMark(titles.get(ttys.get(s.sessionId)!) ?? "") }))) || changed;
  for (const [id, r] of roles) {
    const a = agents[id];
    if (!a) continue;
    if (!r.want) { roleNames.save(r.project, r.role, { name: a.name, mark: a.mark }); continue; }
    if (a.roleName === r.want.name) { if (!holder(id, (o) => o.mark === r.want!.mark && !!r.want!.mark)) roleNameTaken.delete(id); continue; }
    const by = holder(id, (o) => o.name.toLowerCase() === r.want!.name.toLowerCase());
    if (by) { roleNameTaken.set(id, agents[by].name); continue; }
    Object.assign(a, { name: r.want.name, custom: true, roleName: r.want.name });
    roleNameTaken.delete(id);
    changed = true;
  }
  for (const id of roleNameTaken.keys()) if (!roles.has(id)) roleNameTaken.delete(id);
  marked.clear();
  const used = new Set<string>();
  for (const s of inTabs) { const a = agents[s.sessionId]; if (a && !used.has(a.mark)) { used.add(a.mark); marked.add(s.sessionId); } }
  const writes: string[] = [];
  for (const id of marked) {
    const a = agents[id], tty = ttys.get(id)!, title = titles.get(tty);
    if (title === undefined) continue;
    const r = roles.get(id), label = r && `${r.project} ${r.role}`;
    const want = tabTitle(title, a, label);
    if (want !== title) writes.push(tty, want);
    if (a.tab !== a.name) { a.tab = a.name; changed = true; }
    if (a.tabLabel !== label) { if (label) a.tabLabel = label; else delete a.tabLabel; changed = true; }
  }
  if (changed) names.write();
  if (writes.length) await run(["osascript", SCRIPT, "settitles", ...writes]);
}

async function nameRoute(req: Request, id: string) {
  const body = await writeGuard(req);
  if (body instanceof Response) return body;
  if (typeof body.name !== "string") return fail(400, "expected {\"name\": \"...\"}");
  const ids = (await liveEntries()).map((s) => s.sessionId);
  if (!ids.includes(id)) return fail(404, "no running session with that id");
  if (!agentOf(id)) return fail(422, "the session has no marker, so it has no name to change");
  const [status, error] = rename(names.read(), id, body.name, ids);
  if (error) return fail(status, error);
  names.write();
  // Renaming a session in a role renames the role (project-roles criterion 5).
  const s = (await liveEntries()).find((e) => e.sessionId === id), r = s && await roleFor(s), a = agentOf(id)!;
  if (r) roleNames.save(r.project, r.role, { name: a.name, mark: a.mark });
  return Response.json({ ok: true, agent: agentOf(id)!.name });
}

// Who each name is, for an agent told to "tell Ginny": `session` is the name Claude Code knows it by.
async function agentList() {
  const out = await Promise.all((await liveEntries()).map(async (s) => {
    const a = agentOf(s.sessionId), tp = a && findTranscript(s.sessionId);
    if (!a) return [];
    const r = await roleFor(s);
    return [{ agent: a.name, mark: a.mark, session: s.name, sessionId: s.sessionId, pid: s.pid, status: s.status, cwd: s.cwd, title: tp && lastDigest(tp)?.title,
      ...(r && { project: r.project, role: r.role }) }];
  }));
  return out.flat();
}
// Not when imported by the tests.
if (TAB_MARKS && import.meta.main) {
  let marking = false;
  const tick = async () => { if (marking) return; marking = true; try { await markTabs(); } catch {} finally { marking = false; } };
  setTimeout(tick, 0); setInterval(tick, 5000);
}

// ---- Reply attachments (design/concepts/reply-attachments.md) ----
const ATTACHMENTS = join(HOME, "Library", "Caches", "session-board", "attachments");
async function attachRoute(req: Request, id: string) {
  // The same Host and Origin check as the JSON write routes; the body is the file itself.
  if (!guardVerdict({ host: req.headers.get("host"), origin: req.headers.get("origin") }))
    return fail(403, "requests are only accepted from the dashboard page");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_ATTACHMENT) return fail(413, "a file can be at most 10 MB");
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.length > MAX_ATTACHMENT) return fail(413, "a file can be at most 10 MB");
  if (!body.length) return fail(400, "the file is empty");
  const ext = sniff(req.headers.get("content-type"), body);
  if (!ext) return fail(415, "only PNG, JPEG, GIF, WebP and PDF files can be attached");
  if (!(await liveEntries()).some((s) => s.sessionId === id)) return fail(404, "no running session with that id");
  try { return Response.json({ ok: true, path: save(ATTACHMENTS, ext, body) }); }
  catch (e) { return fail(500, `the file could not be saved: ${(e as Error).message}`); }
}
if (import.meta.main) { prune(ATTACHMENTS); setInterval(() => prune(ATTACHMENTS), 3_600_000); }

// ---- Prompt delivery (design/concepts/prompt-delivery.md) ----
const MAX_TEXT = 20_000;
// Statuses in which the session's input box is open. Claude Code writes `shell` in place of `idle`
// while a background bash task it started is still running (read from 2.1.331); it is at the prompt.
const AT_PROMPT = new Set(["idle", "shell"]);
const MAX_BODY = 64 * 1024;
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));

// Line breaks normalised to \n; every other control character (C0 except tab and \n, DEL, C1) removed,
// so the text can only ever be typed as text, never act as a key press.
function cleanPrompt(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
}

// Resolved the same way the dashboard lists sessions, so what a card shows and what receives
// a reply (or a close) cannot disagree. See design/concepts/prompt-delivery.md.
async function liveSession(id: string) {
  return (await liveEntries()).find((s) => s.sessionId === id);
}

async function run(cmd: string[]) {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out: out.trim(), err: err.trim(), code };
}

const MOVED_ON = "the session has moved on since this reply was written, so it was not sent; read its latest reply, then send again";
async function deliverPrompt(id: string, raw: string, expect?: string): Promise<[number, string | null, string?]> {
  const text = cleanPrompt(raw);
  if (!text) return [400, "the reply is empty"];
  if (text.length > MAX_TEXT) return [413, "the reply is longer than 20,000 characters"];
  const s = await liveSession(id);
  if (!s) return [404, "no running session with that id"];
  const before = await promptState(s);
  if (!before.ready) return [409, "the session is busy; wait until it is idle"];
  if (expect !== undefined && expect !== before.key) return [409, MOVED_ON, before.key];
  const tty = (await run(["ps", "-o", "tty=", "-p", String(s.pid)])).out;
  if (!tty || tty.startsWith("?")) return [422, "the session has no terminal"];
  // Checked again as late as possible, just before typing: the session may have woken (an agent
  // finished) or started working in the moments since (prompt-delivery criterion 14).
  // What was appended meanwhile is read first, so the registry status checked here is the latest.
  if (before.tp) await digest(before.tp);
  const now = await liveSession(id);
  const after = now && now.pid === s.pid ? await promptState(now) : undefined;
  if (!after?.ready) return [409, "the session started working just now, so the reply was not sent"];
  if (after.key !== before.key) return [409, MOVED_ON, after.key];
  const r = await run(["osascript", join(import.meta.dir, "terminal.applescript"), "type", `/dev/${tty}`, text]);
  if (r.code !== 0) {
    if (/-1743|not allowed|not authori[sz]ed/i.test(r.err))
      return [502, "macOS has not allowed the dashboard to control Terminal (System Settings > Privacy & Security > Automation)"];
    return [502, `Terminal could not be controlled: ${r.err.slice(0, 200)}`];
  }
  if (r.out === "notab") return [422, "the session is not running in a Terminal tab"];
  return (await confirmSubmit(now, after.key, tty)) ? [200, null] : [502, NOT_SUBMITTED];
}

// The carriage return after the text can be read as part of a paste while a long text is still
// arriving, leaving the reply unsubmitted in the input box. So the reply is only reported sent once
// the session has recorded it: its replyKey or its registry status changed. Until then Return is
// pressed again; in an empty input box it does nothing (prompt-delivery 13a, 13b).
const SUBMIT_RETRIES = 3;
const SUBMIT_WAIT_MS = 1500;
const NOT_SUBMITTED = "the reply was typed into the session's terminal but not submitted; press Return there to send it";
async function submitted(s: any, key: string) {
  const now = await liveSession(s.sessionId);
  if (!now || now.pid !== s.pid || now.status !== s.status) return true;
  return (await promptState(now)).key !== key;
}
async function confirmSubmit(s: any, key: string, tty: string) {
  for (let tries = 0; ; tries++) {
    for (const end = Date.now() + SUBMIT_WAIT_MS; Date.now() < end; await sleep(250))
      if (await submitted(s, key)) return true;
    if (tries === SUBMIT_RETRIES) return false;
    console.log(`reply to ${s.sessionId} not submitted yet; pressing Return again (${tries + 1} of ${SUBMIT_RETRIES})`);
    await run(["osascript", join(import.meta.dir, "terminal.applescript"), "keys", `/dev/${tty}`, "\r"]);
  }
}

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status });

// Shared guard for the write routes (design/concepts/http-api.md). Returns the parsed body, or a refusal.
// Who may write: the dashboard page, by its Origin; and, where `agents` is set, a local agent, by a
// custom header and no Origin (http-api criteria 8 to 8c). A web page cannot send that header:
// it would need a CORS preflight, which this server never grants.
export function guardVerdict(h: { host?: string | null; origin?: string | null; agentHeader?: string | null }, agents = false, port = PORT): "page" | "agent" | null {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (!hosts.has(h.host ?? "")) return null;
  if (h.origin != null) return [...hosts].some((x) => `http://${x}` === h.origin) ? "page" : null;
  return agents && AGENT_START && h.agentHeader === "agent" ? "agent" : null;
}

async function writeGuard(req: Request, agents = false): Promise<any | Response> {
  const who = guardVerdict({ host: req.headers.get("host"), origin: req.headers.get("origin"), agentHeader: req.headers.get("x-session-board") }, agents);
  if (!who) return fail(403, agents
    ? "requests are only accepted from the dashboard page, or from a local agent sending X-Session-Board: agent"
    : "requests are only accepted from the dashboard page");
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return fail(415, "expected application/json");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, "request too large");
  const body = await req.text();
  if (body.length > MAX_BODY) return fail(413, "request too large");
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {}
  return fail(400, "expected a JSON object");
}

async function promptRoute(req: Request, id: string) {
  const body = await writeGuard(req);
  if (body instanceof Response) return body;
  if (typeof body.text !== "string" || (body.expect !== undefined && typeof body.expect !== "string"))
    return fail(400, "expected {\"text\": \"...\", \"expect\"?: \"<replyKey>\"}");
  const [status, error, replyKey] = await deliverPrompt(id, body.text, body.expect);
  if (error && replyKey) return Response.json({ ok: false, error, replyKey }, { status });
  if (error === NOT_SUBMITTED) return Response.json({ ok: false, error, typed: true }, { status });
  return error ? fail(status, error) : Response.json({ ok: true });
}

// ---- Session closing (design/concepts/session-closing.md) ----
async function closeSession(id: string, confirmed: boolean): Promise<[number, string | null, string?]> {
  const s = await liveSession(id);
  if (!s) return [404, "no running session with that id"];
  if (!isSameProcess(s, (await procInfo([s.pid])).get(s.pid)))
    return [422, `process ${s.pid} is not this session's Claude Code process`];
  const tp = findTranscript(id);
  const label = attention(s.status, tp ? await digest(tp) : { tickets: [] }, true);
  if (label !== "idle" && !confirmed)
    return [409, `confirmation needed: the session is ${label === "working" ? "working" : "waiting on you"}`];
  const [tty, pgid] = (await run(["ps", "-o", "tty=,pgid=", "-p", String(s.pid)])).out.trim().split(/\s+/);

  // claude leads the process group its MCP servers, caffeinate and background tasks join, so
  // signal the group and they stop with it. Only when claude is the leader, so nothing outside
  // the session is touched. See design/concepts/session-closing.md criterion 6a.
  const target = Number(pgid) === s.pid ? -s.pid : s.pid;
  try { process.kill(target, "SIGTERM"); } catch {}
  for (let i = 0; i < 50 && alive(s.pid); i++) await sleep(100);
  if (alive(s.pid)) {
    try { process.kill(target, "SIGKILL"); } catch {}
    for (let i = 0; i < 20 && alive(s.pid); i++) await sleep(100);
  }
  if (alive(s.pid)) return [502, `process ${s.pid} did not stop`];

  if (!tty || tty.startsWith("?")) return [200, null, "the session had no Terminal tab"];
  // The shell can briefly run something of its own as the job ends; give the tab up to 3 s to
  // hold only login and the shell before the script judges it (criterion 6b).
  for (let i = 0; i < 30 && !onlyShell((await run(["ps", "-t", tty, "-o", "comm="])).out); i++) await sleep(100);
  const r = await run(["osascript", join(import.meta.dir, "terminal.applescript"), "close", `/dev/${tty}`]);
  if (r.code !== 0) return [200, null, "the tab was left open: Terminal could not be controlled"];
  if (r.out === "closed") return [200, null, "the tab was closed"];
  if (r.out === "shared") return [200, null, "the tab was left open: Terminal listed it with other tabs"];
  if (r.out.startsWith("busy:")) return [200, null, `the tab was left open: still running ${r.out.slice(5)}`];
  return [200, null, "no Terminal tab was found"];
}

async function closeRoute(req: Request, id: string) {
  const body = await writeGuard(req);
  if (body instanceof Response) return body;
  if (body.confirmed !== undefined && typeof body.confirmed !== "boolean") return fail(400, "confirmed must be true or false");
  const [status, error, windowResult] = await closeSession(id, body.confirmed === true);
  return error ? fail(status, error) : Response.json({ ok: true, window: windowResult });
}

// ---- Question answering (design/concepts/question-answering.md) ----
// Claude Code writes a question's tool call to the transcript only once it is answered, so an open
// question is read from the session's Terminal tab. Every write to the tab ends in a line feed, which
// the menu reads as Enter, so each step moves the highlight with arrow keys and lets that Enter act.
// The highlight and ticks are read from the screen before every step: pressing up from the first
// option wraps to "Chat about this" and declines the question, so the highlight cannot be reset blind.
const UP = "\x1b[A", DOWN = "\x1b[B";
const PASTE_START = "\x1b[200~", PASTE_END = "\x1b[201~";
const SCRIPT = join(import.meta.dir, "terminal.applescript");
const squash = (t: string) => t.replace(/\s+/g, " ").trim();
const moves = (from: number, to: number) => (to > from ? DOWN : UP).repeat(Math.abs(to - from));

type Tab = { title: string; done: boolean };
type MenuOption = { label: string; description?: string; ticked?: boolean; preview?: string };
type Menu =
  | { kind: "question"; tabs: Tab[]; question: string; multi: boolean; options: MenuOption[]; cursor: number;
      freeText: boolean; typed?: string }
  | { kind: "review"; tabs: Tab[]; answers: { question: string; answer: string }[]; unanswered: boolean; onSubmit: boolean };

const OPTION_LINE = /^(❯| ) (\d+)\. (?:\[(.)\] )?(.*)$/;
// A long or multi-line question is drawn with a "│ " gutter, on the question page and the review.
const unGutter = (l: string) => l.replace(/^(\s*)│ ?/, "$1");

// Reads the review screen: each answered question ("● ", wrapped lines indented) and its answer
// ("→ ", wrapped lines indented by three spaces), gutter or not.
function parseReview(body: string[]): { question: string; answer: string }[] {
  const answers: { question: string; answer: string }[] = [];
  let into: "question" | "answer" | null = null;
  for (const raw of body.slice(body.findIndex((l) => /^Review your answers$/.test(l.trim())) + 1)) {
    if (OPTION_LINE.test(raw)) break; // "1. Submit answers"
    const l = unGutter(raw), t = l.trim();
    const q = t.match(/^● (.*)$/), a = t.match(/^→ (.*)$/);
    if (q) { answers.push({ question: q[1], answer: "" }); into = "question"; }
    else if (a && answers.length) { answers[answers.length - 1].answer = a[1]; into = "answer"; }
    else if (t && into && /^\s{3,}\S/.test(l)) answers[answers.length - 1][into] += " " + t;
    else into = null;
  }
  return answers.map((x) => ({ question: squash(x.question), answer: squash(x.answer) }));
}

// The preview layout puts a box beside the options, starting at the same column on every line.
// Returns each line split into its left (options) and right (box) parts, and the box's contents.
function splitPreview(lines: string[]): { left: string[]; preview?: string } {
  const top = lines.findIndex((l) => /\S.*\s┌─+┐\s*$/.test(l) || /^\s+┌─+┐\s*$/.test(l));
  if (top < 0) return { left: lines };
  const col = lines[top].indexOf("┌"), box: string[] = [];
  let open = true;
  const left = lines.map((l, i) => {
    if (i < top) return l;
    // A wide character in an option label shifts the box on that line, so find its border near col.
    const at = l.slice(Math.max(0, col - 3)).search(/[┌│└]/);
    const cut = at >= 0 && l.length > col - 3 ? Math.max(0, col - 3) + at : Math.min(l.length, col);
    const right = l.slice(cut);
    if (open && i > top) {
      if (/^└/.test(right)) open = false;
      else box.push(right.replace(/^│ ?/, "").replace(/\s*│\s*$/, ""));
    }
    return l.slice(0, cut).replace(/\s+$/, "");
  });
  return { left, preview: box.join("\n").replace(/\s+$/, "") || undefined };
}

// The two layouts' tab rows. Up to 2.1.337: "← ☐ Colour  ☒ Size  ✔ Submit →", or "☐ Colour" for one
// question. From 2.1.339: "Ask · Colour" for one question, "Ask  Colour ✔   Size   Submit" for several,
// with every line of the menu indented by two spaces.
const OLD_TABS = /^(←\s+)?\s*[☐☒] /, NEW_TABS = /^ {2}Ask(?: · \S| {2,}\S)/;

function readTabs(row: string, layout: "old" | "new"): Tab[] {
  if (layout === "old")
    return [...row.matchAll(/([☐☒])\s+(.+?)(?=\s{2,}|\s*[☐☒✔→]|$)/g)].map((m) => ({ title: m[2].trim(), done: m[1] === "☒" }));
  const one = row.match(/^ {2}Ask · (.+)$/);
  const titles = one ? [one[1]] : row.trim().split(/\s{2,}/).slice(1).filter((t) => t !== "Submit");
  return titles.map((t) => ({ title: t.replace(/\s*✔$/, "").trim(), done: /✔$/.test(t) }));
}

// The review screen from 2.1.339: one "Header:  answer" line per question, wrapped answers indented.
function parseReviewByHeader(body: string[]): { question: string; answer: string }[] {
  const answers: { question: string; answer: string }[] = [];
  for (const l of body) {
    if (OPTION_LINE.test(l)) break; // "1. Submit answers"
    const m = l.match(/^(\S[^:]*):\s+(\S.*)$/);
    if (m) answers.push({ question: m[1], answer: m[2] });
    else if (answers.length && /^\s{2,}\S/.test(l)) answers[answers.length - 1].answer += " " + l.trim();
  }
  return answers.map((x) => ({ question: squash(x.question), answer: squash(x.answer) }));
}

// Parses the question menu drawn at the bottom of a tab's text, or returns undefined.
function parseMenu(screen: string): Menu | undefined {
  const lines = screen.replace(/\s+$/, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  let top = -1, layout: "old" | "new" = "old";
  for (let i = lines.length - 2; i >= Math.max(0, lines.length - 150); i--) {
    if (!/^─{20,}$/.test(lines[i])) continue;
    if (OLD_TABS.test(lines[i + 1])) { top = i; break; }
    if (NEW_TABS.test(lines[i + 1])) { top = i; layout = "new"; break; }
  }
  if (top < 0) return;
  const tabs = readTabs(lines[top + 1], layout);
  // The new layout indents the whole menu by two spaces; without them its rows read as the old ones.
  const body = lines.slice(top + 2).map((l) => (layout === "new" ? l.replace(/^ {2}/, "") : l));

  if (layout === "new" && body.some((l) => /^(❯| ) 1\. Submit answers$/.test(l))) {
    return {
      kind: "review", tabs, answers: parseReviewByHeader(body),
      unanswered: body.some((l) => /unanswered/i.test(l)) || tabs.some((t) => !t.done),
      onSubmit: body.some((l) => /^❯ 1\. Submit answers$/.test(l)),
    };
  }
  if (body.some((l) => /^Review your answers$/.test(l.trim()))) {
    if (!body.some((l) => l.startsWith("❯ "))) return;
    return {
      kind: "review", tabs, answers: parseReview(body),
      unanswered: body.some((l) => /questions are unanswered/.test(l)),
      onSubmit: body.some((l) => /^❯ 1\. Submit answers$/.test(l)),
    };
  }

  const footer = body.findIndex((l) => /^(Enter to select|↑\/↓ to navigate)/.test(l));
  // The menu must be the last thing drawn, apart from the rule that carries a named session's name
  // ("──── Garden planner ─").
  if (footer < 0 || body.slice(footer + 1).some((l) => l.trim() && !/^─{3,}( .+ ─+)?$/.test(l))) return;
  const first = body.findIndex((l) => OPTION_LINE.test(l));
  if (first < 0 || first > footer) return;
  const question = squash(body.slice(0, first).map(unGutter).join(" "));
  const rule = body.findIndex((l, i) => i > first && /^─{20,}$/.test(l)); // "Chat about this" sits below it
  const { left, preview } = splitPreview(body.slice(first, rule > 0 && rule < footer ? rule : footer));
  const rows: (MenuOption & { k: number; on: boolean })[] = [];
  let submitRow = false;
  for (const line of left) {
    const m = line.match(OPTION_LINE);
    if (m) {
      if (Number(m[2]) !== rows.length + 1) return;
      rows.push({ k: rows.length + 1, on: m[1] === "❯", label: m[4], ...(m[3] !== undefined && { ticked: m[3] !== " " }) });
    } else if (/^(❯|\s)\s+(Next|Submit)$/.test(line)) { submitRow = line.startsWith("❯"); }
    else if (rows.length && /^\s{4,}\S/.test(line) && !/^\s*Notes: /.test(line)) {
      const o = rows[rows.length - 1];
      o.description = squash(`${o.description ?? ""} ${line}`);
    }
  }
  // The "Type something" row is always the last numbered row, except in the preview layout, which has
  // none and whose footer offers notes. Once text is typed into it, the row shows the text instead of
  // its placeholder.
  const freeText = preview === undefined && !/n to add notes/.test(body[footer]) && rows.length > 1;
  const typeRow = freeText ? rows.pop()! : undefined;
  let typed: string | undefined;
  if (typeRow) {
    const t = squash(`${typeRow.label} ${typeRow.description ?? ""}`);
    if (!/^Type something( else)?\.?$/.test(t)) typed = t;
  }
  const cursor = submitRow ? rows.length + 2 : typeRow?.on ? rows.length + 1 : (rows.find((r) => r.on)?.k ?? 0);
  const options: MenuOption[] = rows.map(({ k, on, ...o }) => (preview !== undefined && on ? { ...o, preview } : o));
  if (!question || !options.length || !cursor) return;
  return {
    kind: "question", tabs, question, multi: options.some((o) => o.ticked !== undefined), options, cursor,
    freeText, ...(typed !== undefined && { typed }),
  };
}

async function ttyOf(pid: number) {
  const t = (await run(["ps", "-o", "tty=", "-p", String(pid)])).out;
  return t && !t.startsWith("?") ? `/dev/${t}` : undefined;
}

async function term(action: "screen" | "keys", tty: string, keys?: string) {
  const r = await run(["osascript", SCRIPT, action, tty, ...(keys === undefined ? [] : [keys])]);
  if (r.code !== 0) throw new Error(/-1743|not allowed|not authori[sz]ed/i.test(r.err)
    ? "macOS has not allowed the dashboard to control Terminal (System Settings > Privacy & Security > Automation)"
    : `Terminal could not be controlled: ${r.err.slice(0, 200)}`);
  if (r.out === "notab") throw new Error("the session is not running in a Terminal tab");
  return r.out;
}

// The open menu of a session waiting on input, read at most every two seconds per session.
const menuCache = new Map<number, { at: number; menu?: Menu }>();
async function menuFor(s: any): Promise<Menu | undefined> {
  if (s.status !== "waiting" || s.waitingFor !== "input needed") return;
  const hit = menuCache.get(s.pid);
  if (hit && Date.now() - hit.at < 2000) return hit.menu;
  let menu: Menu | undefined;
  try {
    const tty = await ttyOf(s.pid);
    if (tty) menu = parseMenu(await term("screen", tty));
  } catch {}
  menuCache.set(s.pid, { at: Date.now(), menu });
  return menu;
}

const cleanAnswerText = (t: string) => cleanPrompt(t).replace(/\s*\n\s*/g, " ");
const sameQuestion = (m: Menu | undefined, question: string, labels: string[]) =>
  m?.kind === "question" && m.question === squash(question) &&
  m.options.length === labels.length && m.options.every((o, i) => o.label === labels[i]);

type AnswerBody = { question?: string; labels?: string[]; choices?: number[]; text?: string; review?: string };

async function answerMenu(id: string, b: AnswerBody): Promise<[number, string | null, string?]> {
  const s = await liveSession(id);
  if (!s) return [404, "no running session with that id"];
  if (s.status !== "waiting") return [409, "the session is no longer waiting on you"];
  const tty = await ttyOf(s.pid);
  if (!tty) return [422, "the session has no terminal"];
  menuCache.delete(s.pid);
  const settle = async (from: Menu): Promise<[number, string | null, string?]> => {
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      const now = await liveSession(id);
      if (!now || now.status !== "waiting") return [200, null, "answered"];
      const m = parseMenu(await term("screen", tty));
      if (from.kind === "review" ? m?.kind !== "review" : !sameQuestion(m, from.question, from.options.map((o) => o.label)))
        return [200, null, m?.kind === "review" ? "review" : m ? "next question" : "answered"];
    }
    return [502, "the keys were sent but the terminal still shows the same screen; check it there"];
  };

  try {
    const m = parseMenu(await term("screen", tty));
    if (b.review !== undefined) {
      if (b.review !== "submit") return [400, "review must be \"submit\""];
      if (m?.kind !== "review" || !m.onSubmit) return [409, "the terminal is not showing the review screen with \"Submit answers\" highlighted"];
      await term("keys", tty, "");
      return await settle(m);
    }
    if (typeof b.question !== "string" || !Array.isArray(b.labels) || !sameQuestion(m, b.question, b.labels))
      return [409, "the terminal is showing a different question; wait for the board to refresh and try again"];
    const q = m as Extract<Menu, { kind: "question" }>, n = q.options.length;
    const choices = b.choices ?? [], text = b.text === undefined ? undefined : cleanAnswerText(b.text);
    if (!choices.every((c) => Number.isInteger(c) && c >= 0 && c < n) || new Set(choices).size !== choices.length)
      return [400, "an option number is out of range"];
    if (text !== undefined && (!text || text.length > 1000)) return [400, "the typed answer must be 1 to 1,000 characters"];
    if (text !== undefined && (q.multi || !q.freeText)) return [400, "this question takes no typed answer"];
    // Text already typed into the row is submitted as it stands; other text would be appended to it.
    const asTyped = text !== undefined && q.typed !== undefined && squash(text) === q.typed;
    if (text !== undefined && q.typed !== undefined && !asTyped)
      return [409, "the terminal already has other text typed in \"Type something\"; clear it there first"];
    if (q.multi ? !choices.length || text !== undefined : choices.length + (text !== undefined ? 1 : 0) !== 1)
      return [400, q.multi ? "choose at least one option" : "choose exactly one option or type an answer"];

    if (!q.multi) {
      // Sent as a bracketed paste: unmarked, a long text and the write's line feed were read as one paste,
      // which left the text unsubmitted with the line feed in it. cleanAnswerText removed ESC from the text.
      await term("keys", tty, moves(q.cursor, text !== undefined ? n + 1 : choices[0] + 1) +
        (text === undefined || asTyped ? "" : `${PASTE_START}${text}${PASTE_END}`));
      return await settle(q);
    }
    const want = new Set(choices.map((c) => c + 1));
    let cur: Menu | undefined = q;
    for (let k = 1; k <= n; k++) {
      if (cur.kind !== "question") break;
      if (!!cur.options[k - 1].ticked === want.has(k)) continue;
      await term("keys", tty, moves(cur.cursor, k));
      await sleep(400);
      cur = parseMenu(await term("screen", tty));
      if (!sameQuestion(cur, q.question, q.options.map((o) => o.label)) || !!(cur as typeof q).options[k - 1].ticked !== want.has(k))
        return [502, `option ${k} did not change as expected; check the terminal`];
    }
    await term("keys", tty, moves((cur as typeof q).cursor, n + 2));
    return await settle(q);
  } catch (e) {
    return [502, (e as Error).message];
  }
}

async function answerRoute(req: Request, id: string) {
  const b = await writeGuard(req);
  if (b instanceof Response) return b;
  const okArr = (v: unknown, t: string) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === t));
  if (!(b.review !== undefined || (typeof b.question === "string" && okArr(b.labels, "string") && b.labels &&
        okArr(b.choices, "number") && (b.text === undefined || typeof b.text === "string"))))
    return fail(400, "expected {\"question\", \"labels\", \"choices\" or \"text\"} or {\"review\": \"submit\"}");
  const [status, error, next] = await answerMenu(id, b);
  return error ? fail(status, error) : Response.json({ ok: true, next });
}

// ---- Session starting (design/concepts/session-starting.md) ----
// The directory, a session to resume (or none), and a permission mode, all already checked.
// The live sessions' ttys let the script open the tab in the window they are in (criterion 1b).
async function openSession(dir: string, args: string[]): Promise<[number, string | null, any?]> {
  const near = [...new Set((await liveTtys()).values())].join(",");
  const r = await run(["osascript", SCRIPT, "new", dir, near, ...args]);
  if (r.code !== 0) {
    if (/-1743|not allowed|not authori[sz]ed/i.test(r.err))
      return [502, "macOS has not allowed the dashboard to control Terminal (System Settings > Privacy & Security > Automation)"];
    return [502, `Terminal could not be controlled: ${r.err.slice(0, 200)}`];
  }
  if (r.out === "tab" || r.out === "tab:merged") return [200, null, { opened: "tab" }];
  if (r.out === "window") return [200, null, { opened: "window" }];
  const why = r.out.replace(/^window:notab:?/, "").trim();
  const denied = /-1719|-25211|1002|assistive|not allowed/i.test(why);
  return [200, null, { opened: "window", note: denied || !why
    ? "a tab could not be opened, so a window was; to open tabs, allow bun in System Settings > Privacy & Security > Accessibility"
    : `a tab could not be opened, so a window was: ${why.slice(0, 200)}` }];
}

const isDirectory = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// Whether you have accepted Claude Code's trust prompt for a directory or a folder above it, as
// ~/.claude.json records it (session-starting criterion 15b).
export function trusted(dir: string, config = join(HOME, ".claude.json")): boolean {
  let projects: any;
  try { projects = JSON.parse(readFileSync(config, "utf8"))?.projects; } catch { return false; }
  for (let d = dir.replace(/\/+$/, "") || "/"; ; d = dirname(d)) {
    if (projects?.[d]?.hasTrustDialogAccepted === true) return true;
    if (d === "/" || d === ".") return false;
  }
}

async function startSession(raw: string, flags: string[], role?: string, worktree = false): Promise<[number, string | null, any?]> {
  if (!raw.trim() || raw.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(raw))
    return [400, "the directory must be 1 to 1,024 characters with no control characters"];
  const dir = raw.trim().replace(/^~(?=\/|$)/, HOME);
  if (!dir.startsWith("/")) return [400, "the directory must be an absolute path"];
  if (!isDirectory(dir)) return [400, `${dir} is not a directory`];
  // Claude Code makes the worktree; outside git it would only print an error (session-starting 15).
  if (worktree && !(await gitCommonDir(dir))) return [400, `${dir} is not in a git repository, so it cannot have a worktree`];
  if (worktree && !trusted(dir)) return [400, `Claude Code makes a worktree only in a folder you have trusted: start a session in ${dir} once, accept the trust prompt, then try again`];
  const extra = worktree ? ["--worktree"] : [];
  // Only a role the project offers (session-starting criterion 14, project-roles 9).
  if (role !== undefined) {
    const { root } = await projectOf(dir, gitCommonDir);
    if (!AGENT_RE.test(role) || !offeredRoles(root, ROLE_PLUGINS).some((r) => r.agent === role)) return [400, `the project does not offer the role ${role}`];
    return openSession(dir, [...flags, "--agent", role, ...extra]);
  }
  return openSession(dir, [...flags, ...extra]);
}

// Resumed in the directory its transcript records, and only when no process holds it.
async function resumeSession(id: string, flags: string[]): Promise<[number, string | null, any?]> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return [404, "no session with that id"];
  const tp = findTranscript(id);
  if (!tp) return [404, "no session with that id"];
  if (await liveSession(id)) return [409, "that session is already running"];
  const dir = (await digest(tp)).startCwd;
  if (!dir) return [422, "the session's transcript does not record its directory"];
  if (!isDirectory(dir)) return [422, `the session's directory ${dir} no longer exists`];
  // `claude --resume` alone drops the agent, so a session is resumed into its role (session-starting 14a).
  const agent = (await digest(tp)).agentSetting;
  return openSession(dir, ["--resume", id, ...flags, ...(agent && AGENT_RE.test(agent) ? ["--agent", agent] : [])]);
}

async function newRoute(req: Request) {
  const body = await writeGuard(req, true);
  if (body instanceof Response) return body;
  // Logged, so a session an agent started can be traced to it (http-api criterion 8b).
  if (!req.headers.get("origin")) {
    const from = req.headers.get("x-session-board-from") ?? "";
    console.log(`agent request to ${typeof body.resume === "string" ? `resume ${body.resume}` : `start a session in ${body.cwd}`}${/^[0-9a-f-]{36}$/.test(from) ? ` from session ${from}` : ""}`);
  }
  const mode = body.mode ?? PERMISSION_MODE;
  if (typeof mode !== "string" || !Object.hasOwn(PERMISSION_FLAGS, mode))
    return fail(400, "mode must be \"skip\", \"auto\" or \"ask\"");
  const flags = PERMISSION_FLAGS[mode];
  let result: [number, string | null, any?];
  if (typeof body.resume === "string") result = await resumeSession(body.resume, flags);
  else if (typeof body.cwd === "string") {
    if (body.role !== undefined && (typeof body.role !== "string" || !body.role)) return fail(400, "role must be a role's agent value");
    if (body.worktree !== undefined && typeof body.worktree !== "boolean") return fail(400, "worktree must be true or false");
    result = await startSession(body.cwd, flags, body.role, body.worktree === true);
  }
  else return fail(400, "expected {\"cwd\": \"<directory>\"} or {\"resume\": \"<session id>\"}");
  const [status, error, extra] = result;
  return error ? fail(status, error) : Response.json({ ok: true, mode, ...extra });
}

const page = readFileSync(join(import.meta.dir, "index.html"), "utf8");
const STARTED_AT = new Date().toISOString();
// Hash of the code and .env this process loaded. watchdog.sh compares it with the files on disk
// and restarts the service when they differ.
const envPath = join(import.meta.dir, ".env");
const CODE_HASH = createHash("sha256")
  .update(readFileSync(join(import.meta.dir, "server.ts")))
  .update(readFileSync(join(import.meta.dir, "names.ts")))
  .update(readFileSync(join(import.meta.dir, "requests.ts")))
  .update(readFileSync(join(import.meta.dir, "history.ts")))
  .update(readFileSync(join(import.meta.dir, "roles.ts")))
  .update(readFileSync(join(import.meta.dir, "attachments.ts")))
  .update(readFileSync(join(import.meta.dir, "index.html")))
  .update(existsSync(envPath) ? readFileSync(envPath) : "")
  .digest("hex");

if (import.meta.main) Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  // Reading a terminal's menu can be slow on an overloaded machine; the default is 10 seconds.
  idleTimeout: 60,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/api/sessions/new" && req.method === "POST") return newRoute(req);
    const attach = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/attach$/);
    if (attach && req.method === "POST") return attachRoute(req, attach[1]);
    const write = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/(prompt|close|answer|name|permission|input)$/);
    if (write && req.method === "POST") {
      if (write[2] === "permission" || write[2] === "input") return requestRoute(req, write[1], write[2] === "input" ? "input" : "permission");
      return ({ prompt: promptRoute, close: closeRoute, answer: answerRoute, name: nameRoute } as const)[write[2] as "prompt"](req, write[1]);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("not found", { status: 404 });
    if (url.pathname === "/healthz")
      return Response.json({ ok: true, pid: process.pid, startedAt: STARTED_AT, codeHash: CODE_HASH, runtime: process.execPath, bunVersion: Bun.version,
        load: loadavg()[0], cores: cpus().length, reading: [...readings.values()].filter((r) => r.running).length });
    if (url.pathname === "/api/agents") return Response.json({ agents: await agentList() });
    if (url.pathname === "/api/roles") return rolesRoute(url);
    const hist = url.pathname.match(/^\/api\/sessions\/([0-9a-f-]{36})\/history$/);
    if (hist) return historyRoute(url, hist[1]);
    if (url.pathname === "/api/sessions") {
      const data = await collect();
      // A session waiting on input gets the menu it is showing, read from its Terminal tab.
      const entries = await liveEntries();
      await Promise.all(data.live.map(async (s: any) => {
        const raw = entries.find((e) => e.sessionId === s.sessionId);
        const menu = raw && !s.inputRequest && await menuFor(raw);
        if (menu) s.menu = menu;
        // Waiting on something the board shows nothing for: the card says to answer it in the terminal
        // rather than showing nothing (question-answering criterion 1c, http-api criterion 7e).
        Object.assign(s, unansweredFlags(raw, { menu: !!menu, permission: !!s.permission, inputRequest: !!s.inputRequest }));
      }));
      return Response.json(data);
    }
    if (url.pathname === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    return new Response("not found", { status: 404 });
  },
});
if (import.meta.main) console.log(`session board on http://127.0.0.1:${PORT}`);

export { parseMenu, digest, agentRunning, costOf, promptReady, readRegistryText, repairRegistry };
