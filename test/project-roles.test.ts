// Project roles criteria 1, 2 and 5 to 9 (design/concepts/project-roles.md), and the tab title form
// of agent-names criterion 7, against throwaway folders.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AGENT_RE, offeredRoles, projectOf, roleOf, roleStore, rolesFile } from "../roles.ts";
import { MARKS, tabTitle } from "../names.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "roles-"));
const agent = (dir: string, name: string, description?: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\n${description ? `description: ${description}\n` : ""}---\nYou are the ${name}.\n`);
};

test("the role is the agent without its plugin (criterion 1)", () => {
  expect(roleOf("lead")).toBe("lead");
  expect(roleOf("roles:lead")).toBe("lead");
  expect(roleOf(undefined)).toBeUndefined();
  expect(roleOf("")).toBeUndefined();
});

test("the project is the main working tree, for a worktree too (criterion 2)", async () => {
  const git = async (cwd: string) => ({ "/src/bookkee": "/src/bookkee/.git", "/src/bookkee/.claude/worktrees/w1": "/src/bookkee/.git", "/srv/bare.git": "/srv/bare.git" } as Record<string, string>)[cwd];
  expect(await projectOf("/src/bookkee", git)).toEqual({ project: "bookkee", root: "/src/bookkee" });
  expect(await projectOf("/src/bookkee/.claude/worktrees/w1", git)).toEqual({ project: "bookkee", root: "/src/bookkee" });
  expect((await projectOf("/srv/bare.git", git)).project).toBe("bare.git");
  expect(await projectOf("/tmp/scratch", git)).toEqual({ project: "scratch", root: "/tmp/scratch" });
});

test("roles.json is read entry by entry, and bad entries are skipped (criterion 6)", () => {
  const root = tmp();
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude", "roles.json"), JSON.stringify({ roles: { lead: { name: "Ginny", mark: "🟠" }, research: { name: "Rex" }, bad: { mark: "🟠" }, odd: { name: "X", mark: "🐙" } } }));
  expect(rolesFile(root, MARKS)).toEqual({ lead: { name: "Ginny", mark: "🟠" }, research: { name: "Rex" } });
  writeFileSync(join(root, ".claude", "roles.json"), "{ not json");
  expect(rolesFile(root, MARKS)).toEqual({});
  expect(rolesFile(tmp(), MARKS)).toEqual({});
});

test("a project offers its own agents and the role plugins', its own winning (criteria 7 and 8)", () => {
  const root = tmp(), plugin = tmp(), other = tmp(), installed = join(tmp(), "installed_plugins.json");
  agent(join(root, ".claude", "agents"), "lead", "Leads this project");
  agent(join(plugin, "agents"), "lead", "Template lead");
  agent(join(plugin, "agents"), "research", "Researches ideas");
  agent(join(other, "agents"), "reviewer");
  writeFileSync(installed, JSON.stringify({ version: 2, plugins: {
    "roles@our-marketplace": [{ scope: "user", installPath: plugin }],
    "other@somewhere": [{ scope: "user", installPath: other }],
  } }));
  expect(offeredRoles(root, ["roles"], installed)).toEqual([
    { role: "lead", agent: "lead", description: "Leads this project", source: "project" },
    { role: "research", agent: "roles:research", description: "Researches ideas", source: "plugin" },
  ]);
  expect(offeredRoles(root, [], installed)).toEqual([{ role: "lead", agent: "lead", description: "Leads this project", source: "project" }]);
  expect(offeredRoles(root, ["not-installed"], installed).map((r) => r.role)).toEqual(["lead"]);
  expect(offeredRoles(root, ["roles"], join(tmp(), "missing.json")).map((r) => r.agent)).toEqual(["lead"]);
});

test("only plain agent values pass (criterion 9)", () => {
  for (const ok of ["lead", "roles:lead", "a.b_c-d:e"]) expect(AGENT_RE.test(ok)).toBe(true);
  for (const bad of ["", "lead; rm -rf ~", "a:b:c", "$(x)", "lead name", ":lead"]) expect(AGENT_RE.test(bad)).toBe(false);
});

test("a role's name on this machine is saved and read back (criteria 3 and 5)", () => {
  const path = join(tmp(), "sub", "role-names.json");
  const a = roleStore(path);
  expect(a.read()).toEqual({});
  a.save("bookkee", "lead", { name: "Ginny", mark: "🟠" });
  expect(roleStore(path).read()).toEqual({ "bookkee/lead": { name: "Ginny", mark: "🟠" } });
  a.save("bookkee", "lead", { name: "Gin", mark: "🟠" });
  expect(roleStore(path).read()["bookkee/lead"].name).toBe("Gin");
});

test("a tab title carries project and role after the name, and is rewritten cleanly (agent-names 7)", () => {
  const a = { mark: "🟠", name: "Ginny", seenAt: 0 };
  expect(tabTitle("✳ Fix the export", a, "bookkee lead")).toBe("🟠 Ginny · bookkee lead ✳ Fix the export");
  const written = { ...a, tab: "Ginny", tabLabel: "bookkee lead" };
  expect(tabTitle("🟠 Ginny · bookkee lead ✳ Fix the export", written, "bookkee lead")).toBe("🟠 Ginny · bookkee lead ✳ Fix the export");
  expect(tabTitle("🟠 Ginny · bookkee lead ✳ Fix", written, "bookkee research")).toBe("🟠 Ginny · bookkee research ✳ Fix");
  expect(tabTitle("🟠 Ginny · bookkee lead ✳ Fix", written)).toBe("🟠 Ginny ✳ Fix");
  expect(tabTitle("✳ Fix", a)).toBe("🟠 Ginny ✳ Fix");
});
