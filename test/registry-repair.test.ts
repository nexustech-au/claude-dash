// Session discovery criteria 7 to 7d (design/concepts/session-discovery.md): a registry file
// left with stray characters after its entry is repaired; any other damage is reported.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readRegistryText, repairRegistry } from "../server.ts";

const entry = { pid: 4242, sessionId: "00000000-0000-4000-8000-000000000000", name: "Garden planner", status: "busy" };
const text = JSON.stringify(entry);

test("a valid file is read as it is", () => {
  expect(readRegistryText(text, 4242)).toEqual({ entry });
});

test("stray characters after a complete entry: the entry, marked for repair", () => {
  expect(readRegistryText(text + "}", 4242)).toEqual({ entry, repair: true, stray: 1 });
  expect(readRegistryText(text + 'Xyz"}\n', 4242)).toEqual({ entry, repair: true, stray: 6 });
});

test("a brace inside a string does not cut the entry short", () => {
  const e = { ...entry, name: "a } b" };
  expect(readRegistryText(JSON.stringify(e) + "}", 4242)).toEqual({ entry: e, repair: true, stray: 1 });
});

test("a cut-off file is reported, not repaired", () => {
  const r = readRegistryText(text.slice(0, 40), 4242);
  expect("error" in r).toBe(true);
});

test("an entry whose pid is not the file's is reported, not repaired", () => {
  expect("error" in readRegistryText(text + "}", 9999)).toBe(true);
});

test("an entry without a session id is reported, not repaired", () => {
  expect("error" in readRegistryText('{"pid":4242}}', 4242)).toBe(true);
});

test("an empty or garbled file is reported", () => {
  expect("error" in readRegistryText("", 4242)).toBe(true);
  expect("error" in readRegistryText("\u0000\u0000\u0000", 4242)).toBe(true);
});

test("repair rewrites the file as the entry alone and leaves no temporary file", () => {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const p = join(dir, "4242.json");
  writeFileSync(p, text + "}");
  expect(repairRegistry(p, text + "}", entry)).toBe(true);
  expect(JSON.parse(readFileSync(p, "utf8"))).toEqual(entry);
  expect(readdirSync(dir)).toEqual(["4242.json"]);
});

test("repair leaves a file alone that changed after it was read", () => {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const p = join(dir, "4242.json");
  const newer = JSON.stringify({ ...entry, status: "idle" });
  writeFileSync(p, newer);
  expect(repairRegistry(p, text + "}", entry)).toBe(false);
  expect(readFileSync(p, "utf8")).toBe(newer);
});
