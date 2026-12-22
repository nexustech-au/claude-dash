// Agent names (design/concepts/agent-names.md).
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MARKS, NAMES, assign, rename, store, tabTitle, type Agents } from "../names.ts";

const live = (...ids: string[]) => ids.map((id) => ({ id }));
const show = (a: Agents, id: string) => `${a[id]?.mark} ${a[id]?.name}`;

test("eighteen markers, each with its own name", () => {
  expect(MARKS.length).toBe(18);
  expect(new Set(Object.values(NAMES)).size).toBe(18);
  // Circles and squares in turn.
  expect(MARKS.map((m) => ("🔴🟠🟡🟢🔵🟣🟤⚫⚪".includes(m) ? "o" : "s")).join("")).toBe("os".repeat(9));
});

test("new sessions get a marker and its name, and keep them", () => {
  const a: Agents = {};
  expect(assign(a, live("a", "b"), 1)).toBe(true);
  expect([show(a, "a"), show(a, "b")]).toEqual(["🔴 Ruby", "🟦 Blake"]);
  expect(assign(a, live("b", "a"), 2)).toBe(false);
  expect(show(a, "b")).toBe("🟦 Blake");
});

test("a closed session's marker is the last to be reused, so it is there on resume", () => {
  const a: Agents = {};
  assign(a, live("a", "b"), 1);
  assign(a, live("b", "c"), 2);
  expect(show(a, "c")).toBe("🟠 Olivia");
  assign(a, live("b", "c", "a"), 3);
  expect(show(a, "a")).toBe("🔴 Ruby");
});

test("a marker already in the tab is kept, unless someone holds it", () => {
  const a: Agents = {};
  assign(a, [{ id: "a", titleMark: "🟣" }, { id: "b", titleMark: "🟣" }], 1);
  expect(show(a, "a")).toBe("🟣 Violet");
  expect(a.b.mark).not.toBe("🟣");
});

test("a returning session whose marker is taken: its own name goes, a chosen one stays", () => {
  const a: Agents = {
    old: { mark: "🔴", name: "Ruby", seenAt: 1 }, mine: { mark: "🔴", name: "Captain", custom: true, seenAt: 1 },
    now: { mark: "🔴", name: "Ruby", seenAt: 1 },
  };
  assign(a, live("now", "old", "mine"), 2);
  expect(show(a, "now")).toBe("🔴 Ruby");
  expect(a.old.name).toBe(NAMES[a.old.mark]);
  expect(a.mine.name).toBe("Captain");
  expect(new Set([a.now.mark, a.old.mark, a.mine.mark]).size).toBe(3);
});

test("a name from an older list is replaced, unless you chose it", () => {
  const a: Agents = {
    a: { mark: "⚪", name: "Bruno", seenAt: 1 }, b: { mark: "🟤", name: "Garry", custom: true, seenAt: 1 },
    c: { mark: "🔴", name: "Ruby 2", seenAt: 1 },
  };
  expect(assign(a, live("a", "b", "c"), 2)).toBe(true);
  expect([a.a.name, a.b.name, a.c.name]).toEqual(["Pearl", "Garry", "Ruby 2"]);
  expect(assign(a, live("a", "b", "c"), 3)).toBe(false);
});

test("a nineteenth session has no marker or name", () => {
  const a: Agents = {}, ids = Array.from({ length: 19 }, (_, i) => `s${i}`);
  assign(a, live(...ids), 1);
  expect(Object.keys(a).length).toBe(18);
  expect(a.s18).toBeUndefined();
});

test("rename: rules, uniqueness among open sessions, and back to the usual name", () => {
  const a: Agents = {};
  assign(a, live("a", "b"), 1);
  expect(rename(a, "a", "  Zoë   O'Brien-2 ", ["a", "b"])).toEqual([200, null]);
  expect(a.a).toMatchObject({ name: "Zoë O'Brien-2", custom: true });
  expect(rename(a, "a", "blake", ["a", "b"])[0]).toBe(409);
  expect(rename(a, "a", "blake", ["a"])[0]).toBe(200);
  for (const bad of ["<b>", "🟠", "-x", "x".repeat(25), "a\u0007b"]) expect(rename(a, "b", bad, ["a", "b"])[0]).toBe(400);
  expect(rename(a, "b", "", ["a", "b"])).toEqual([200, null]);
  expect(a.b).toMatchObject({ name: "Blake 2" });
  expect(a.b.custom).toBeUndefined();
  expect(rename(a, "none", "Bob", ["a"])[0]).toBe(422);
});

test("tab titles: marker and name in front, replaced after a rename, never doubled", () => {
  const o = { mark: "🟠", name: "Olivia", seenAt: 1 };
  expect(tabTitle("✳ Garden planner", o)).toBe("🟠 Olivia ✳ Garden planner");
  expect(tabTitle("🟠 ✳ Garden planner", o)).toBe("🟠 Olivia ✳ Garden planner");
  expect(tabTitle("🟠 Olivia ✳ Garden planner", o)).toBe("🟠 Olivia ✳ Garden planner");
  expect(tabTitle("🟠 Olivia ✳ Garden planner", { ...o, name: "Liv", tab: "Olivia" })).toBe("🟠 Liv ✳ Garden planner");
  expect(tabTitle("Olivia plan", o)).toBe("🟠 Olivia Olivia plan");
  expect(tabTitle("", o)).toBe("🟠 Olivia");
  expect(tabTitle("🟠 Olivia", o)).toBe("🟠 Olivia");
});

test("the file: saved, read back, edits noticed, damage put aside", () => {
  const p = join(mkdtempSync(join(tmpdir(), "names-")), "sub", "names.json");
  const one = store(p);
  assign(one.read(), live("a"), 1);
  one.write();
  expect(show(store(p).read(), "a")).toBe("🔴 Ruby");
  writeFileSync(p, JSON.stringify({ agents: { a: { mark: "🔴", name: "Rosie", custom: true, seenAt: 1 }, bad: { mark: "x", name: "y", seenAt: 1 } } }));
  expect(one.read()).toEqual({ a: { mark: "🔴", name: "Rosie", custom: true, seenAt: 1 } });
  writeFileSync(p, "{ not json");
  expect(show(one.read(), "a")).toBe("🔴 Rosie");
  expect(existsSync(`${p}.unreadable`)).toBe(true);
});
