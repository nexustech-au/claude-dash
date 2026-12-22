// Watchdog criteria 3 to 3c (design/concepts/watchdog.md), with stand-ins for the system commands.
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

async function watchdog(o: { up?: string; load: number; silentFor?: number; health?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "watchdog-")), state = join(dir, "silent"), calls = join(dir, "restarts");
  const stub = (name: string, body: string) => { writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  stub("sleep", "exit 0");
  stub("curl", o.health ? `echo '${o.health}'` : "exit 7");
  stub("launchctl", `if [ "$1" = print ]; then ${o.up ? 'printf "\\tpid = 4242\\n"' : ":"}; else echo "$@" >> "${calls}"; fi`);
  stub("ps", `echo "  ${o.up ?? ""}"`);
  stub("sysctl", `case "$2" in vm.loadavg) echo "{ ${o.load} 1.00 1.00 }";; hw.ncpu) echo 8;; esac`);
  if (o.silentFor !== undefined) writeFileSync(state, String(Math.floor(Date.now() / 1000) - o.silentFor));
  const r = Bun.spawn(["/bin/bash", join(import.meta.dir, "..", "watchdog.sh")],
    { stdout: "pipe", stderr: "ignore", env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, SESSION_BOARD_WATCHDOG_STATE: state } });
  const log = await new Response(r.stdout).text();
  await r.exited;
  return { restarted: existsSync(calls), noted: existsSync(state), log };
}

// macOS checks each new stand-in the first time it runs, which can take a second or more.
const LIMIT = 30_000;

test("quiet machine: not answering is restarted, but not in the first minute", async () => {
  const [old, young] = await Promise.all([watchdog({ up: "05:00", load: 2 }), watchdog({ up: "00:40", load: 2 })]);
  expect(old.restarted).toBe(true);
  expect(young.restarted).toBe(false);
  expect(young.noted).toBe(true);
  expect(young.log).toContain("waiting (up 40s");
}, LIMIT);

test("overloaded machine: restarted only after five minutes up and five minutes silent", async () => {
  const [first, silent, young, hung] = await Promise.all([
    watchdog({ up: "02-03:04:05", load: 60 }), watchdog({ up: "02-03:04:05", load: 60, silentFor: 200 }),
    watchdog({ up: "04:00", load: 60, silentFor: 400 }), watchdog({ up: "02-03:04:05", load: 60, silentFor: 310 }),
  ]);
  expect([first, silent, young].map((r) => r.restarted)).toEqual([false, false, false]);
  expect(hung.restarted).toBe(true);
  expect(hung.noted).toBe(false);
  expect(hung.log).toContain("up 183845s");
}, LIMIT);

test("no process at all is restarted at once, however busy", async () => {
  expect((await watchdog({ load: 60 })).restarted).toBe(true);
}, LIMIT);

test("an answer ends the silence", async () => {
  expect((await watchdog({ up: "05:00", load: 60, silentFor: 200, health: '{"ok":true,"codeHash":"x"}' })).noted).toBe(false);
}, LIMIT);
