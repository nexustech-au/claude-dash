// Permission answering (design/concepts/permission-answering.md): the hook, the request
// mailbox, answers, and the hook entries in settings.json.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  applyHooks, checkContent, deliverAnswer, listRequests, parseFields, ruleText, shorten,
  validateAnswer, withdraw, writeRequest, type Field, type OpenRequest,
} from "../requests.ts";

const HOOK = join(import.meta.dir, "..", "dialog-hook.ts");
const SID = "11111111-2222-4333-8444-555555555555";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fresh = () => mkdtempSync(join(tmpdir(), "board-requests-"));
const requestFiles = (dir: string) => readdirSync(dir).filter((f) => /^[0-9a-f-]{36}\.json$/.test(f));

async function until<T>(f: () => T | undefined, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await sleep(50);
  }
}

// A board that answers /healthz, for input requests (criterion 6).
const board = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) });
afterAll(() => board.stop(true));

function runHook(input: unknown, dir: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", HOOK], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, SESSION_BOARD_REQUESTS: dir, SESSION_BOARD_PORT: "1", ...env },
  });
  p.stdin.write(typeof input === "string" ? input : JSON.stringify(input));
  p.stdin.end();
  return { p, out: async () => { await p.exited; return (await new Response(p.stdout).text()).trim(); } };
}

const bash = {
  session_id: SID, hook_event_name: "PermissionRequest", tool_name: "Bash",
  tool_input: { command: "curl -sI https://example.com | head -1", description: "Fetch the status line" },
  permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "curl -sI https://example.com" }], behavior: "allow", destination: "localSettings" }],
};
const elicit = {
  session_id: SID, hook_event_name: "Elicitation", mcp_server_name: "elicit", message: "Which colour?", mode: "form",
  requested_schema: { type: "object", properties: {
    colour: { type: "string", title: "Colour", enum: ["red", "green"] },
    note: { type: "string", title: "Note", description: "Anything else" },
    count: { type: "integer", title: "How many", minimum: 1 },
    loud: { type: "boolean", title: "Loud" },
  }, required: ["colour"] },
};

// ---- The hook (criteria 1 to 8) ----

test("1, 3: a permission request is written, answered with allow, and cleaned up", async () => {
  const dir = fresh();
  const h = runHook(bash, dir);
  const f = await until(() => requestFiles(dir)[0]);
  expect((statSync(dir).mode & 0o777).toString(8)).toBe("700");
  expect((statSync(join(dir, f)).mode & 0o777).toString(8)).toBe("600");
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  expect(r).toMatchObject({ kind: "permission", sessionId: SID, tool: "Bash", input: bash.tool_input, always: ["Bash(curl -sI https://example.com)"] });
  expect(r.hookPid).toBe(h.p.pid);
  expect(typeof r.hookStart).toBe("number");
  expect(f).toBe(`${r.id}.json`);
  writeFileSync(join(dir, `${r.id}.answer.json`), JSON.stringify({ decision: "allow" }));
  expect(JSON.parse(await h.out())).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  expect(readdirSync(dir)).toEqual([]);
});

test("3: always passes the hook's own suggestions; deny passes the message or a default", async () => {
  for (const [answer, decision] of [
    [{ decision: "always" }, { behavior: "allow", updatedPermissions: bash.permission_suggestions }],
    [{ decision: "deny", message: "Not that host." }, { behavior: "deny", message: "Not that host." }],
    [{ decision: "deny" }, { behavior: "deny", message: "Denied from the session board." }],
  ] as const) {
    const dir = fresh();
    const h = runHook(bash, dir);
    const f = await until(() => requestFiles(dir)[0]);
    writeFileSync(join(dir, f.replace(".json", ".answer.json")), JSON.stringify(answer));
    expect(JSON.parse(await h.out()).hookSpecificOutput.decision).toEqual(decision);
  }
});

test("3: a plan is approved with its own input", async () => {
  const dir = fresh();
  const plan = { session_id: SID, hook_event_name: "PermissionRequest", tool_name: "ExitPlanMode", tool_input: { plan: "**Context:** add a file", planFilePath: "/p.md" } };
  const h = runHook(plan, dir);
  const f = await until(() => requestFiles(dir)[0]);
  writeFileSync(join(dir, f.replace(".json", ".answer.json")), JSON.stringify({ decision: "allow" }));
  expect(JSON.parse(await h.out()).hookSpecificOutput.decision).toEqual({ behavior: "allow", updatedInput: plan.tool_input });
});

test("4: a bad answer is dropped and the hook keeps waiting; always with no suggestions is allow", async () => {
  const dir = fresh();
  const h = runHook({ ...bash, permission_suggestions: undefined }, dir);
  const f = await until(() => requestFiles(dir)[0]);
  const ans = join(dir, f.replace(".json", ".answer.json"));
  writeFileSync(ans, "{\"decision\": \"maybe\"}");
  await until(() => !existsSync(ans) || undefined);
  expect(requestFiles(dir)).toEqual([f]);
  writeFileSync(ans, JSON.stringify({ decision: "always" }));
  expect(JSON.parse(await h.out()).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
});

test("2: AskUserQuestion and malformed input are left alone at once", async () => {
  const dir = fresh();
  for (const input of [{ ...bash, tool_name: "AskUserQuestion" }, "not json", { tool_name: "Bash" }]) {
    const t = Date.now();
    expect(await runHook(input, dir).out()).toBe("");
    expect(Date.now() - t).toBeLessThan(2000);
  }
  expect(readdirSync(dir)).toEqual([]);
});

test("5: SIGTERM removes the request and prints nothing", async () => {
  const dir = fresh();
  const h = runHook(bash, dir);
  await until(() => requestFiles(dir)[0]);
  h.p.kill("SIGTERM");
  expect(await h.out()).toBe("");
  expect(readdirSync(dir)).toEqual([]);
});

test("6: an input request with no board running is left to the terminal at once", async () => {
  const dir = fresh();
  expect(await runHook(elicit, dir).out()).toBe("");
  expect(readdirSync(dir)).toEqual([]);
});

test("6: url mode, and a schema with an unsupported field, are left to the terminal at once", async () => {
  const dir = fresh();
  const env = { SESSION_BOARD_PORT: String(board.port) };
  expect(await runHook({ ...elicit, mode: "url", url: "https://example.com" }, dir, env).out()).toBe("");
  const odd = { ...elicit, requested_schema: { type: "object", properties: { o: { type: "object" } } } };
  expect(await runHook(odd, dir, env).out()).toBe("");
  expect(readdirSync(dir)).toEqual([]);
});

test("6, 8: with the board running, an input request waits and passes the values", async () => {
  const dir = fresh();
  const h = runHook(elicit, dir, { SESSION_BOARD_PORT: String(board.port) });
  const f = await until(() => requestFiles(dir)[0]);
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  expect(r).toMatchObject({ kind: "input", sessionId: SID, server: "elicit", message: "Which colour?" });
  expect(r.fields.map((x: Field) => [x.name, x.type, x.required])).toEqual([
    ["colour", "choice", true], ["note", "string", false], ["count", "integer", false], ["loud", "boolean", false]]);
  expect(r.until - Date.now()).toBeGreaterThan(9 * 60_000);
  expect(r.until - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  writeFileSync(join(dir, f.replace(".json", ".answer.json")), JSON.stringify({ action: "accept", content: { colour: "green", count: 2 } }));
  expect(JSON.parse(await h.out())).toEqual({ hookSpecificOutput: { hookEventName: "Elicitation", action: "accept", content: { colour: "green", count: 2 } } });
});

test("7, 8: an input hook gives up after its wait; terminal hands it back with no output", async () => {
  const env = { SESSION_BOARD_PORT: String(board.port) };
  let dir = fresh();
  const t = Date.now();
  expect(await runHook(elicit, dir, { ...env, SESSION_BOARD_INPUT_WAIT_MS: "600" }).out()).toBe("");
  expect(Date.now() - t).toBeLessThan(3000);
  expect(readdirSync(dir)).toEqual([]);
  dir = fresh();
  const h = runHook(elicit, dir, env);
  const f = await until(() => requestFiles(dir)[0]);
  writeFileSync(join(dir, f.replace(".json", ".answer.json")), JSON.stringify({ action: "terminal" }));
  expect(await h.out()).toBe("");
  dir = fresh();
  const d = runHook(elicit, dir, env);
  const g = await until(() => requestFiles(dir)[0]);
  writeFileSync(join(dir, g.replace(".json", ".answer.json")), JSON.stringify({ action: "decline" }));
  expect(JSON.parse(await d.out())).toEqual({ hookSpecificOutput: { hookEventName: "Elicitation", action: "decline" } });
});

// ---- Shortening, rules and fields (criteria 1, 6a) ----

test("1: strings are cut to 4,000 characters and the input to 16 KB", () => {
  const s = shorten({ a: "x".repeat(5000), b: [1, "y"] }) as any;
  expect(s.a.length).toBeLessThanOrEqual(4001);
  expect(s.a.endsWith("…")).toBe(true);
  expect(s.b).toEqual([1, "y"]);
  const big = shorten(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, "z".repeat(3000)])));
  expect(JSON.stringify(big).length).toBeLessThanOrEqual(16 * 1024 + 100);
});

test("1: rules as text", () => {
  expect(ruleText(bash.permission_suggestions)).toEqual(["Bash(curl -sI https://example.com)"]);
  expect(ruleText([{ type: "addRules", rules: [{ toolName: "mcp__elicit__ask_colour" }] }])).toEqual(["mcp__elicit__ask_colour"]);
  expect(ruleText(undefined)).toEqual([]);
  expect(ruleText([{ type: "setMode", mode: "acceptEdits" }])).toEqual([]);
});

test("6a: supported fields", () => {
  const f = parseFields({ type: "object", required: ["a"], properties: {
    a: { type: "string", title: "A", minLength: 2, maxLength: 5, format: "email", default: "x@y.z" },
    b: { type: "string", enum: ["r", "g"], enumNames: ["Red", "Green"] },
    c: { type: "string", oneOf: [{ const: "s", title: "Small" }, { const: "l", title: "Large" }] },
    d: { type: "number", minimum: 0, maximum: 1.5, default: 1 },
    e: { type: "boolean", default: true },
    g: { type: "array", items: { enum: ["p", "q"] } },
    h: { type: "array", items: { anyOf: [{ const: "u", title: "Up" }] } },
  } })!;
  expect(f.find((x) => x.name === "a")).toMatchObject({ type: "string", required: true, minLength: 2, maxLength: 5, format: "email", default: "x@y.z" });
  expect(f.find((x) => x.name === "b")!.options).toEqual([{ value: "r", label: "Red" }, { value: "g", label: "Green" }]);
  expect(f.find((x) => x.name === "c")).toMatchObject({ type: "choice", options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] });
  expect(f.find((x) => x.name === "d")).toMatchObject({ type: "number", minimum: 0, maximum: 1.5, default: 1, required: false });
  expect(f.find((x) => x.name === "g")).toMatchObject({ type: "choices", options: [{ value: "p", label: "p" }, { value: "q", label: "q" }] });
  expect(f.find((x) => x.name === "h")!.options).toEqual([{ value: "u", label: "Up" }]);
  expect(parseFields({ type: "object", properties: { o: { type: "object" } } })).toBeUndefined();
  expect(parseFields({ type: "array" })).toBeUndefined();
  expect(parseFields(undefined)).toBeUndefined();
});

test("12: values are checked against the fields", () => {
  const f = parseFields(elicit.requested_schema)!;
  expect(checkContent(f, { colour: "red" })).toBeUndefined();
  expect(checkContent(f, { colour: "red", note: "hi", count: 3, loud: false })).toBeUndefined();
  expect(checkContent(f, {})).toMatch(/Colour/);
  expect(checkContent(f, { colour: "blue" })).toBeDefined();
  expect(checkContent(f, { colour: "red", count: 0 })).toBeDefined();
  expect(checkContent(f, { colour: "red", count: 1.5 })).toBeDefined();
  expect(checkContent(f, { colour: "red", loud: "yes" })).toBeDefined();
  expect(checkContent(f, { colour: "red", extra: 1 })).toBeDefined();
  const s = parseFields({ type: "object", properties: { a: { type: "string", maxLength: 3 }, g: { type: "array", items: { enum: ["p", "q"] } } } })!;
  expect(checkContent(s, { a: "abcd" })).toBeDefined();
  expect(checkContent(s, { g: ["p", "q"] })).toBeUndefined();
  expect(checkContent(s, { g: ["z"] })).toBeDefined();
});

// ---- The server's side (criteria 9 to 14) ----

const permReq = (over: Partial<OpenRequest> = {}): OpenRequest => ({
  v: 1, id: crypto.randomUUID(), kind: "permission", sessionId: SID, hookPid: 1, hookStart: 0,
  at: Date.now(), tool: "Bash", input: bash.tool_input, always: ["Bash(x)"], ...over,
} as OpenRequest);

test("9, 10: only requests whose hook is alive are open; dead ones are deleted once settled", () => {
  const dir = fresh();
  const live = permReq({ hookPid: 101, at: Date.now() - 1000 });
  const older = permReq({ hookPid: 102, at: Date.now() - 5000 });
  const dead = permReq({ hookPid: 103, at: Date.now() - 20_000 });
  const young = permReq({ hookPid: 104, at: Date.now() - 1000 });
  for (const r of [live, older, dead, young]) writeRequest(dir, r);
  writeFileSync(join(dir, `${dead.id}.answer.json`), "{}");
  const open = listRequests(dir, (pid) => pid === 101 || pid === 102);
  expect(open.map((r) => r.id)).toEqual([older.id, live.id]);
  expect(existsSync(join(dir, `${dead.id}.json`))).toBe(false);
  expect(existsSync(join(dir, `${dead.id}.answer.json`))).toBe(false);
  expect(existsSync(join(dir, `${young.id}.json`))).toBe(true);
});

test("11a: permission answers are checked", () => {
  const r = permReq(), none = permReq({ always: [] });
  expect(validateAnswer(r, { decision: "allow" })).toEqual({ decision: "allow" });
  expect(validateAnswer(r, { decision: "always" })).toEqual({ decision: "always" });
  expect(validateAnswer(r, { decision: "deny", message: "no\nthanks\u0007" })).toEqual({ decision: "deny", message: "no thanks" });
  expect(typeof validateAnswer(none, { decision: "always" })).toBe("string");
  expect(typeof validateAnswer(r, { decision: "maybe" })).toBe("string");
  expect(typeof validateAnswer(r, { decision: "allow", message: "x" })).toBe("string");
  expect((validateAnswer(r, { decision: "deny", message: "m".repeat(2000) }) as any).message.length).toBe(1000);
  const input = { ...permReq(), kind: "input", fields: parseFields(elicit.requested_schema)!, server: "elicit", message: "?", until: 0 } as OpenRequest;
  expect(validateAnswer(input, { action: "accept", content: { colour: "red" } })).toEqual({ action: "accept", content: { colour: "red" } });
  expect(typeof validateAnswer(input, { action: "accept", content: {} })).toBe("string");
  expect(typeof validateAnswer(input, { action: "decline", content: { colour: "red" } })).toBe("string");
  expect(validateAnswer(input, { action: "terminal" })).toEqual({ action: "terminal" });
  expect(typeof validateAnswer(input, { decision: "allow" })).toBe("string");
});

test("11, 14: an answer taken by the hook succeeds", async () => {
  const dir = fresh();
  const h = runHook(bash, dir);
  const f = await until(() => requestFiles(dir)[0]);
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  expect(await deliverAnswer(dir, r, { decision: "allow" }, 5000)).toBe(true);
  expect(JSON.parse(await h.out()).hookSpecificOutput.decision.behavior).toBe("allow");
});

test("14: an answer not taken in time is withdrawn, and a withdrawn answer is never taken", async () => {
  const dir = fresh();
  const r = permReq();
  writeRequest(dir, r);
  expect(await deliverAnswer(dir, r, { decision: "allow" }, 300)).toBe(false);
  expect(readdirSync(dir)).toEqual([`${r.id}.json`]);
  writeFileSync(join(dir, `${r.id}.answer.json`), "{}");
  expect(withdraw(dir, r.id)).toBe(true);
  expect(withdraw(dir, r.id)).toBe(false);
});

// ---- Settings (criteria 16, 17) ----

test("16: install adds the two hooks and keeps everything else", () => {
  const other = { matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/audit" }] };
  const settings = { model: "x", hooks: { PermissionRequest: [other], PreToolUse: [other] } };
  const out = applyHooks(structuredClone(settings), "install", "/opt/bun", "/repo/dialog-hook.ts");
  expect(out.model).toBe("x");
  expect(out.hooks.PreToolUse).toEqual([other]);
  expect(out.hooks.PermissionRequest).toEqual([other, { hooks: [{ type: "command", command: "\"/opt/bun\" \"/repo/dialog-hook.ts\"", timeout: 86400 }] }]);
  expect(out.hooks.Elicitation).toEqual([{ hooks: [{ type: "command", command: "\"/opt/bun\" \"/repo/dialog-hook.ts\"", timeout: 660 }] }]);
  // Reinstalling from another path replaces ours, not adds a second.
  const again = applyHooks(structuredClone(out), "install", "/opt/bun2", "/repo2/dialog-hook.ts");
  expect(again.hooks.PermissionRequest.length).toBe(2);
  expect(again.hooks.PermissionRequest[1].hooks[0].command).toBe("\"/opt/bun2\" \"/repo2/dialog-hook.ts\"");
});

test("17: uninstall removes only ours, and drops an event left empty", () => {
  const other = { hooks: [{ type: "command", command: "/usr/local/bin/audit" }] };
  const installed = applyHooks({ hooks: { PermissionRequest: [other] } }, "install", "/opt/bun", "/repo/dialog-hook.ts");
  const out = applyHooks(installed, "uninstall", "/opt/bun", "/repo/dialog-hook.ts");
  expect(out.hooks).toEqual({ PermissionRequest: [other] });
  expect(applyHooks(applyHooks({}, "install", "b", "/r/dialog-hook.ts"), "uninstall", "b", "/r/dialog-hook.ts")).toEqual({});
});
