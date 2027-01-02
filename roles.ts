// Project roles (design/concepts/project-roles.md): a session's role is the Claude Code agent it runs
// as, its project the repository's main working tree, and a role keeps its name and marker.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";

export const AGENT_RE = /^[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+)?$/;
const PLUGIN_RE = /^[A-Za-z0-9._-]+$/;

// The role is the agent's name without any `<plugin>:` in front (criterion 1).
export const roleOf = (agent?: string) => (agent ? agent.slice(agent.lastIndexOf(":") + 1) || undefined : undefined);

export type Pair = { name: string; mark?: string };
export type Offered = { role: string; agent: string; description?: string; source: "project" | "plugin" };

// The project a directory belongs to: its repository's main working tree (criterion 2). Asked of git
// once per directory; `git` is passed in so the tests need no repository.
const projects = new Map<string, { project: string; root: string }>();
export async function projectOf(cwd: string, gitCommonDir: (cwd: string) => Promise<string | undefined>) {
  const known = projects.get(cwd);
  if (known) return known;
  const common = await gitCommonDir(cwd);
  // The common directory is <main working tree>/.git, or the repository itself when it is bare.
  const root = common ? (basename(common) === ".git" ? dirname(common) : common) : cwd;
  const found = { project: basename(root) || root, root };
  projects.set(cwd, found);
  return found;
}

// A project's `.claude/roles.json`, read only (criterion 6): entries that are not right are skipped.
export function rolesFile(root: string, marks: string[]): Record<string, Pair> {
  let o: any;
  try { o = JSON.parse(readFileSync(join(root, ".claude", "roles.json"), "utf8")); } catch { return {}; }
  const out: Record<string, Pair> = {};
  for (const [role, v] of Object.entries(o?.roles ?? {})) {
    const e: any = v;
    if (typeof e?.name !== "string" || !e.name.trim()) continue;
    if (e.mark !== undefined && !marks.includes(e.mark)) continue;
    out[role] = { name: e.name.trim(), ...(e.mark && { mark: e.mark }) };
  }
  return out;
}

// An agent file's `description`, from its frontmatter, when it has one.
function description(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8");
    const fm = text.match(/^---\n([\s\S]*?)\n---/)?.[1];
    const d = fm?.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
    return d || undefined;
  } catch { return undefined; }
}
const agentFiles = (dir: string) => { try { return readdirSync(dir).filter((f) => f.endsWith(".md")); } catch { return []; } };

// The roles a project offers: the role plugins' agents, replaced by the project's own of the same
// role name (criteria 7 and 8).
export function offeredRoles(root: string, plugins: string[], installed = join(homedir(), ".claude", "plugins", "installed_plugins.json")): Offered[] {
  const byRole = new Map<string, Offered>();
  let list: any = {};
  try { const o = JSON.parse(readFileSync(installed, "utf8")); list = o?.plugins ?? o ?? {}; } catch {}
  for (const plugin of plugins.filter((p) => PLUGIN_RE.test(p))) {
    const key = Object.keys(list).find((k) => k.split("@")[0] === plugin);
    const path = key && [].concat(list[key]).map((e: any) => e?.installPath).find((p: any) => typeof p === "string" && existsSync(p));
    if (!path) continue;
    for (const f of agentFiles(join(path, "agents"))) {
      const role = f.slice(0, -3), agent = `${plugin}:${role}`;
      if (AGENT_RE.test(agent) && !byRole.has(role)) byRole.set(role, { role, agent, description: description(join(path, "agents", f)), source: "plugin" });
    }
  }
  for (const f of agentFiles(join(root, ".claude", "agents"))) {
    const role = f.slice(0, -3);
    if (AGENT_RE.test(role)) byRole.set(role, { role, agent: role, description: description(join(root, ".claude", "agents", f)), source: "project" });
  }
  return [...byRole.values()].map((r) => (r.description ? r : { role: r.role, agent: r.agent, source: r.source })).sort((a, b) => a.role.localeCompare(b.role));
}

// The name and marker each role keeps on this machine, keyed `<project>/<role>` (criteria 3 and 5).
export function roleStore(path: string) {
  let pairs: Record<string, Pair> = {}, key = "";
  const stamp = () => { try { const s = statSync(path); return `${s.size}:${s.mtimeMs}`; } catch { return ""; } };
  return {
    read(): Record<string, Pair> {
      const now = stamp();
      if (!now || now === key) return pairs;
      try { pairs = JSON.parse(readFileSync(path, "utf8"))?.roles ?? {}; }
      catch { try { if (existsSync(path)) renameSync(path, `${path}.unreadable`); } catch {} }
      key = now;
      return pairs;
    },
    save(project: string, role: string, pair: Pair) {
      const all = this.read(), k = `${project}/${role}`;
      if (all[k]?.name === pair.name && all[k]?.mark === pair.mark) return;
      all[k] = pair;
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ roles: all }, null, 1));
      renameSync(tmp, path);
      key = stamp();
    },
  };
}
