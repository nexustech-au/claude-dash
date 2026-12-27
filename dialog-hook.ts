// Claude Code's PermissionRequest and Elicitation hook (design/concepts/permission-answering.md).
// Puts the request in the board's mailbox and waits for an answer from the session's card. Prints
// nothing, and so changes nothing, when it is stopped, times out, or the request is not one the
// board answers: Claude Code then shows its own prompt as usual.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INPUT_WAIT_MS, PERMISSION_WAIT_MS, REQUESTS_DIR, inputOutput, parseFields, permissionOutput,
  removeRequest, ruleText, shorten, takeAnswer, writeRequest, type InputAnswer, type OpenRequest, type PermissionAnswer,
} from "./requests.ts";

const POLL_MS = 250;
const started = Date.now();

function boardPort(): number {
  if (process.env.SESSION_BOARD_PORT) return Number(process.env.SESSION_BOARD_PORT);
  const env = join(import.meta.dir, ".env");
  const m = existsSync(env) ? /^SESSION_BOARD_PORT=(\d+)\s*$/m.exec(readFileSync(env, "utf8")) : null;
  return m ? Number(m[1]) : 7377;
}

async function boardUp(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${boardPort()}/healthz`, { signal: AbortSignal.timeout(1000) });
    return r.ok;
  } catch { return false; }
}

// Waits for an answer until the deadline, removing the request however it ends (criteria 3 to 5).
async function wait(r: OpenRequest, until: number): Promise<unknown> {
  let done = false;
  const quit = () => { if (!done) { done = true; removeRequest(REQUESTS_DIR, r.id); } process.exit(0); };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, quit);
  const parent = process.ppid;
  writeRequest(REQUESTS_DIR, r);
  try {
    while (Date.now() < until) {
      const a = takeAnswer(REQUESTS_DIR, r);
      if (a && a !== "bad") return a;
      // Claude Code gone: nobody is left to read an answer.
      if (process.ppid !== parent || process.ppid === 1) return;
      await Bun.sleep(POLL_MS);
    }
  } finally {
    done = true;
    removeRequest(REQUESTS_DIR, r.id);
  }
}

async function main() {
  let input: any;
  try { input = JSON.parse(await Bun.stdin.text()); } catch { return; }
  if (!input || typeof input !== "object" || typeof input.session_id !== "string") return;
  const base = { v: 1 as const, id: crypto.randomUUID(), sessionId: input.session_id, hookPid: process.pid, hookStart: started, at: Date.now() };

  if (input.hook_event_name === "PermissionRequest") {
    // Questions are answered from the terminal screen (design/concepts/question-answering.md).
    if (typeof input.tool_name !== "string" || input.tool_name === "AskUserQuestion") return;
    const r: OpenRequest = {
      ...base, kind: "permission", tool: input.tool_name, input: shorten(input.tool_input ?? {}),
      ...(typeof input.mcp_server?.name === "string" && { mcpServer: input.mcp_server.name }),
      always: ruleText(input.permission_suggestions),
    };
    const a = await wait(r, started + PERMISSION_WAIT_MS) as PermissionAnswer | undefined;
    if (a) console.log(JSON.stringify(permissionOutput(a, input.permission_suggestions, input.tool_name, input.tool_input)));
    return;
  }

  if (input.hook_event_name === "Elicitation") {
    // This hook holds back the terminal's form while it waits, so it waits only for a form the
    // card can show, and only while the board is running to show it (criterion 6).
    if ((input.mode ?? "form") !== "form") return;
    const fields = parseFields(input.requested_schema);
    if (!fields || !(await boardUp())) return;
    const waitMs = Number(process.env.SESSION_BOARD_INPUT_WAIT_MS) || INPUT_WAIT_MS;
    const until = Date.now() + Math.min(waitMs, INPUT_WAIT_MS);
    const r: OpenRequest = {
      ...base, kind: "input", server: String(input.mcp_server_name ?? "MCP server"),
      message: String(input.message ?? ""), fields, until,
    };
    const a = await wait(r, until) as InputAnswer | undefined;
    const out = a && inputOutput(a);
    if (out) console.log(JSON.stringify(out));
  }
}

await main();
process.exit(0);
