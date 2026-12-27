// Permission answering (design/concepts/permission-answering.md): the request mailbox shared by
// dialog-hook.ts, which Claude Code runs for its PermissionRequest and Elicitation hooks, and the
// server, which shows each open request on its session's card and writes the answer.
//
//   <id>.json            an open request, written by the hook
//   <id>.answer.json     an answer, written by the server
//   <id>.taken.json      an answer the hook has claimed (renamed from .answer.json)
//   <id>.withdrawn.json  an answer the server took back (renamed from .answer.json)
//
// A rename succeeds only once, so an answer is either taken by the hook or withdrawn, never both.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export const REQUESTS_DIR = process.env.SESSION_BOARD_REQUESTS || join(homedir(), "Library", "Caches", "session-board", "requests");
export const PERMISSION_WAIT_MS = 24 * 3600_000;
export const INPUT_WAIT_MS = 10 * 60_000;
export const HOOK_SCRIPT = "dialog-hook.ts";
const MAX_STRING = 4000;
const MAX_INPUT = 16 * 1024;
const MAX_MESSAGE = 1000;
const SETTLE_MS = 10_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Option = { value: string; label: string };
export type Field = {
  name: string; title?: string; description?: string; required: boolean;
  type: "string" | "number" | "integer" | "boolean" | "choice" | "choices";
  options?: Option[]; minimum?: number; maximum?: number; minLength?: number; maxLength?: number;
  format?: string; default?: unknown;
};
type Base = { v: 1; id: string; sessionId: string; hookPid: number; hookStart: number; at: number };
export type PermissionRequest = Base & { kind: "permission"; tool: string; input: unknown; mcpServer?: string; always: string[] };
export type InputRequest = Base & { kind: "input"; server: string; message: string; fields: Field[]; until: number };
export type OpenRequest = PermissionRequest | InputRequest;
export type PermissionAnswer = { decision: "allow" | "always" | "deny"; message?: string };
export type InputAnswer = { action: "accept" | "decline" | "cancel" | "terminal"; content?: Record<string, unknown> };
export type Answer = PermissionAnswer | InputAnswer;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

// ---- Shortening (criterion 1) ----

// Each string cut to 4,000 characters, then the whole to 16 KB. The hook answers from the original.
export function shorten(v: unknown): unknown {
  const cut = (x: unknown): unknown =>
    typeof x === "string" ? (x.length > MAX_STRING ? x.slice(0, MAX_STRING) + "…" : x)
    : Array.isArray(x) ? x.map(cut)
    : isObj(x) ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, cut(y)]))
    : x;
  const s = cut(v);
  const json = JSON.stringify(s) ?? "null";
  return json.length <= MAX_INPUT ? s : { shortened: json.slice(0, MAX_INPUT) + "…" };
}

// The rules a "don't ask again" would add, as Claude Code writes them: Tool(content), or Tool.
export function ruleText(suggestions: unknown): string[] {
  if (!Array.isArray(suggestions)) return [];
  const out: string[] = [];
  for (const s of suggestions) {
    if (!isObj(s) || s.type !== "addRules" || !Array.isArray(s.rules)) continue;
    for (const r of s.rules) {
      if (!isObj(r) || typeof r.toolName !== "string") continue;
      out.push(typeof r.ruleContent === "string" ? `${r.toolName}(${r.ruleContent})` : r.toolName);
    }
  }
  return out;
}

// ---- Fields (criterion 6a) ----

function optionsOf(p: Record<string, any>): Option[] | undefined {
  if (Array.isArray(p.enum) && p.enum.every((x: unknown) => typeof x === "string")) {
    const names = Array.isArray(p.enumNames) ? p.enumNames : [];
    return p.enum.map((value: string, i: number) => ({ value, label: typeof names[i] === "string" ? names[i] : value }));
  }
  const list = p.oneOf ?? p.anyOf;
  if (Array.isArray(list) && list.length && list.every((x: any) => isObj(x) && typeof x.const === "string"))
    return list.map((x: any) => ({ value: x.const, label: typeof x.title === "string" ? x.title : x.const }));
}

// The form's fields, or undefined when any property is one the card cannot show.
export function parseFields(schema: unknown): Field[] | undefined {
  if (!isObj(schema) || schema.type !== "object" || !isObj(schema.properties)) return;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields: Field[] = [];
  for (const [name, p] of Object.entries(schema.properties)) {
    if (!isObj(p)) return;
    const f: Field = { name, required: required.has(name), type: "string" };
    if (str(p.title)) f.title = p.title;
    if (str(p.description)) f.description = p.description;
    const options = optionsOf(p);
    if (p.type === "string" && options) Object.assign(f, { type: "choice", options });
    else if (p.type === "string") {
      f.type = "string";
      if (num(p.minLength) !== undefined) f.minLength = p.minLength;
      if (num(p.maxLength) !== undefined) f.maxLength = p.maxLength;
      if (str(p.format)) f.format = p.format;
    } else if (p.type === "number" || p.type === "integer") {
      f.type = p.type;
      if (num(p.minimum) !== undefined) f.minimum = p.minimum;
      if (num(p.maximum) !== undefined) f.maximum = p.maximum;
    } else if (p.type === "boolean") f.type = "boolean";
    else if (p.type === "array" && isObj(p.items) && optionsOf(p.items)) Object.assign(f, { type: "choices", options: optionsOf(p.items) });
    else return;
    if (p.default !== undefined && checkValue(f, p.default) === undefined) f.default = p.default;
    fields.push(f);
  }
  return fields;
}

function checkValue(f: Field, v: unknown): string | undefined {
  const name = f.title ?? f.name;
  switch (f.type) {
    case "boolean": return typeof v === "boolean" ? undefined : `${name} must be true or false`;
    case "choice": return typeof v === "string" && f.options!.some((o) => o.value === v) ? undefined : `${name} must be one of its choices`;
    case "choices": return Array.isArray(v) && v.every((x) => f.options!.some((o) => o.value === x)) ? undefined : `${name} must be some of its choices`;
    case "number": case "integer":
      if (typeof v !== "number" || !Number.isFinite(v) || (f.type === "integer" && !Number.isInteger(v))) return `${name} must be ${f.type === "integer" ? "a whole number" : "a number"}`;
      if (f.minimum !== undefined && v < f.minimum) return `${name} must be at least ${f.minimum}`;
      if (f.maximum !== undefined && v > f.maximum) return `${name} must be at most ${f.maximum}`;
      return;
    case "string":
      if (typeof v !== "string") return `${name} must be text`;
      if (f.minLength !== undefined && v.length < f.minLength) return `${name} must be at least ${f.minLength} characters`;
      if (f.maxLength !== undefined && v.length > f.maxLength) return `${name} must be at most ${f.maxLength} characters`;
  }
}

// An error message, or undefined when the values fit the fields (criterion 12).
export function checkContent(fields: Field[], content: unknown): string | undefined {
  if (!isObj(content)) return "the values must be an object";
  for (const k of Object.keys(content)) if (!fields.some((f) => f.name === k)) return `${k} is not one of the fields`;
  for (const f of fields) {
    if (content[f.name] === undefined) { if (f.required) return `${f.title ?? f.name} is required`; continue; }
    const e = checkValue(f, content[f.name]);
    if (e) return e;
  }
}

// ---- Answers ----

const clean = (t: string) => t.replace(/\s*[\r\n]+\s*/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_MESSAGE);

// An answer from the card, checked against its request (criteria 11a, 12), or the reason it is refused.
export function validateAnswer(r: OpenRequest, b: any): Answer | string {
  if (!isObj(b)) return "expected an object";
  if (r.kind === "permission") {
    if (!["allow", "always", "deny"].includes(b.decision)) return "decision must be allow, always or deny";
    if (b.decision === "always" && !r.always.length) return "this request offers no rule to always allow";
    if (b.message !== undefined && (b.decision !== "deny" || typeof b.message !== "string")) return "a message goes only with deny";
    const message = typeof b.message === "string" ? clean(b.message) : "";
    return message ? { decision: b.decision, message } : { decision: b.decision };
  }
  if (!["accept", "decline", "cancel", "terminal"].includes(b.action)) return "action must be accept, decline, cancel or terminal";
  if (b.action !== "accept") return b.content === undefined ? { action: b.action } : "values go only with accept";
  const e = checkContent(r.fields, b.content ?? {});
  return e ?? { action: "accept", content: b.content ?? {} };
}

// An answer file as the hook reads it, or undefined when it is not one it knows (criterion 4).
export function parseAnswer(kind: OpenRequest["kind"], raw: string): Answer | undefined {
  let b: any;
  try { b = JSON.parse(raw); } catch { return; }
  if (!isObj(b)) return;
  if (kind === "permission") {
    if (!["allow", "always", "deny"].includes(b.decision)) return;
    return { decision: b.decision, ...(typeof b.message === "string" && { message: b.message }) };
  }
  if (!["accept", "decline", "cancel", "terminal"].includes(b.action)) return;
  if (b.action === "accept") return isObj(b.content) ? { action: "accept", content: b.content } : undefined;
  return { action: b.action };
}

// What the hook prints for an answer (criteria 3 and 8); undefined prints nothing. A plan is only
// approved when the allow carries the plan back as updatedInput (measured on 2.1.358).
export function permissionOutput(a: PermissionAnswer, suggestions: unknown, tool?: string, toolInput?: unknown) {
  const plan = tool === "ExitPlanMode" && toolInput !== undefined ? { updatedInput: toolInput } : {};
  const decision = a.decision === "deny"
    ? { behavior: "deny", message: a.message || "Denied from the session board." }
    : a.decision === "always" && Array.isArray(suggestions) && suggestions.length
      ? { behavior: "allow", ...plan, updatedPermissions: suggestions }
      : { behavior: "allow", ...plan };
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}
export function inputOutput(a: InputAnswer) {
  if (a.action === "terminal") return;
  return { hookSpecificOutput: { hookEventName: "Elicitation", action: a.action, ...(a.action === "accept" && { content: a.content }) } };
}

// ---- Files ----

function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}
function writeAtomic(path: string, data: unknown) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  renameSync(tmp, path);
}
const quietRm = (p: string) => { try { rmSync(p, { force: true }); } catch {} };

export function writeRequest(dir: string, r: OpenRequest) {
  ensureDir(dir);
  writeAtomic(join(dir, `${r.id}.json`), r);
}
export function removeRequest(dir: string, id: string) {
  for (const s of ["json", "answer.json", "taken.json"]) quietRm(join(dir, `${id}.${s}`));
}

// The hook's side: claims an answer if there is one. "bad" means one was there and was not valid.
export function takeAnswer(dir: string, r: OpenRequest): Answer | "bad" | undefined {
  const taken = join(dir, `${r.id}.taken.json`);
  try { renameSync(join(dir, `${r.id}.answer.json`), taken); } catch { return; }
  let raw = "";
  try { raw = readFileSync(taken, "utf8"); } catch {}
  quietRm(taken);
  return parseAnswer(r.kind, raw) ?? "bad";
}

// The server's side: takes back an answer the hook has not claimed. True when it was withdrawn.
export function withdraw(dir: string, id: string): boolean {
  const w = join(dir, `${id}.withdrawn.json`);
  try { renameSync(join(dir, `${id}.answer.json`), w); } catch { return false; }
  quietRm(w);
  return true;
}

// Writes the answer and waits for the hook to take it (criteria 11 and 14). True when taken.
export async function deliverAnswer(dir: string, r: OpenRequest, a: Answer, waitMs = 5000): Promise<boolean> {
  writeAtomic(join(dir, `${r.id}.answer.json`), a);
  const end = Date.now() + waitMs;
  const answer = join(dir, `${r.id}.answer.json`);
  while (Date.now() < end) {
    if (!existsSync(answer)) return true;
    await new Promise((res) => setTimeout(res, 100));
  }
  // Not withdrawn means the hook renamed it first: it was taken.
  return !withdraw(dir, r.id);
}

function readRequest(path: string): OpenRequest | undefined {
  try {
    const r = JSON.parse(readFileSync(path, "utf8"));
    if (isObj(r) && r.v === 1 && ID.test(r.id) && typeof r.sessionId === "string" && Number.isInteger(r.hookPid) &&
        (r.kind === "permission" || r.kind === "input")) return r as OpenRequest;
  } catch {}
}

// The open requests, oldest first (criteria 9 and 10). `alive` says whether a request's hook is still
// the process that wrote it; the files of one that is not are deleted once they are 10 seconds old.
export function listRequests(dir: string, alive: (pid: number, start: number) => boolean, now = Date.now()): OpenRequest[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const out: OpenRequest[] = [];
  for (const f of names) {
    const m = /^([0-9a-f-]{36})\.json$/.exec(f);
    if (!m) continue;
    const r = readRequest(join(dir, f));
    if (!r) continue;
    if (alive(r.hookPid, r.hookStart)) out.push(r);
    else if (now - r.at > SETTLE_MS) removeRequest(dir, r.id);
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---- Settings (criteria 16, 17) ----

const ours = (h: any) => isObj(h) && typeof h.command === "string" && /\/dialog-hook\.ts"?\s*$/.test(h.command);
const TIMEOUTS = { PermissionRequest: PERMISSION_WAIT_MS / 1000, Elicitation: INPUT_WAIT_MS / 1000 + 60 } as const;

// settings.json with this project's hook entries put in (install) or taken out (uninstall).
export function applyHooks(settings: any, mode: "install" | "uninstall", bun: string, script: string): any {
  const q = (s: string) => JSON.stringify(s);
  const hooks: Record<string, any[]> = isObj(settings.hooks) ? settings.hooks : {};
  for (const event of Object.keys(TIMEOUTS) as (keyof typeof TIMEOUTS)[]) {
    const list = (Array.isArray(hooks[event]) ? hooks[event] : [])
      .map((m: any) => (isObj(m) && Array.isArray(m.hooks) ? { ...m, hooks: m.hooks.filter((h: any) => !ours(h)) } : m))
      .filter((m: any) => !(isObj(m) && Array.isArray(m.hooks) && !m.hooks.length));
    if (mode === "install") list.push({ hooks: [{ type: "command", command: `${q(bun)} ${q(script)}`, timeout: TIMEOUTS[event] }] });
    if (list.length) hooks[event] = list; else delete hooks[event];
  }
  if (Object.keys(hooks).length) settings.hooks = hooks; else delete settings.hooks;
  return settings;
}
