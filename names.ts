// Agent names (design/concepts/agent-names.md): each marked session has a name that goes with its
// marker, such as 🟠 Ginny. Both are kept on disk by session id, so they last across restarts.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Circles have women's names and squares men's. In the order they are given out: a circle, then a
// square of a different colour, so that sessions started together look and sound different.
export const NAMES: Record<string, string> = {
  "🔴": "Ruby", "🟦": "Blake", "🟠": "Ginny", "🟪": "Percy", "🟡": "Goldie", "🟫": "Bruno",
  "🟢": "Fern", "⬛": "Jett", "🔵": "Skye", "⬜": "Garry", "🟣": "Violet", "🟥": "Marty",
  "🟤": "Hazel", "🟧": "Rusty", "⚫": "Raven", "🟨": "Sonny", "⚪": "Pearl", "🟩": "Basil",
};
export const MARKS = Object.keys(NAMES);

// `custom` is set when you chose the name. `tab` is the name last written in the tab's title, and
// `tabLabel` the project and role written after it (project-roles).
// `roleName` and `roleMark` are the role's pair as last given, so a rename is not undone (project-roles 5).
export type Agent = { mark: string; name: string; custom?: true; tab?: string; tabLabel?: string; roleName?: string; roleMark?: string; seenAt: number };
export type Agents = Record<string, Agent>;

const KEEP = 500;
const SEEN_EVERY_MS = 3_600_000;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// The marker's own name, or with a number when another live session already goes by it.
function defaultName(mark: string, taken: string[]): string {
  let name = NAMES[mark];
  for (let n = 2; taken.some((t) => same(t, name)); n++) name = `${NAMES[mark]} ${n}`;
  return name;
}

// Whether a name that was not chosen is still its marker's, which it is not once NAMES has changed.
const isOwn = (a: Agent) => a.name === NAMES[a.mark] || a.name.startsWith(`${NAMES[a.mark]} `);

// Gives every live session a marker and a name, oldest session first. `titleMark` is the marker its
// tab already shows. Returns whether anything worth saving changed.
export function assign(agents: Agents, live: { id: string; titleMark?: string }[], now = Date.now()): boolean {
  let changed = false;
  const held = new Map<string, string>(); // marker -> session id
  for (const { id } of live) { const a = agents[id]; if (a && !held.has(a.mark)) held.set(a.mark, id); }
  for (const { id, titleMark } of live) if (!agents[id] && titleMark && !held.has(titleMark)) held.set(titleMark, id);
  const markOf = new Map([...held].map(([m, id]) => [id, m]));
  for (const { id } of live) {
    if (markOf.has(id)) continue;
    // Prefer a marker no remembered session has, then the one seen longest ago, so that a session
    // closed recently finds its own free when it is resumed.
    const lastSeen = (m: string) => Math.max(0, ...Object.values(agents).filter((a) => a.mark === m).map((a) => a.seenAt));
    const free = MARKS.filter((m) => !held.has(m)).sort((a, b) => lastSeen(a) - lastSeen(b))[0];
    if (!free) continue;
    held.set(free, id); markOf.set(id, free);
  }
  // Names already settled are taken first, so a newcomer never takes one from a session that has it.
  const taken: string[] = [];
  const waiting: string[] = [];
  for (const { id } of live) {
    const a = agents[id], mark = markOf.get(id);
    if (a && (a.custom || (a.mark === mark && isOwn(a))) && !taken.some((t) => same(t, a.name))) taken.push(a.name);
    else if (mark) waiting.push(id);
    if (a && mark && a.mark !== mark && !waiting.includes(id)) { a.mark = mark; changed = true; }
  }
  for (const id of waiting) {
    const mark = markOf.get(id)!, name = defaultName(mark, taken);
    taken.push(name);
    agents[id] = { mark, name, ...(agents[id]?.tab && { tab: agents[id].tab }), seenAt: now };
    changed = true;
  }
  for (const id of markOf.keys()) if (now - agents[id].seenAt >= SEEN_EVERY_MS) { agents[id].seenAt = now; changed = true; }
  const ids = Object.keys(agents);
  if (ids.length > KEEP) {
    const alive = new Set(live.map((l) => l.id));
    for (const id of ids.filter((i) => !alive.has(i)).sort((a, b) => agents[a].seenAt - agents[b].seenAt).slice(0, ids.length - KEEP)) delete agents[id];
    changed = true;
  }
  return changed;
}

// Renames a live session. An empty name goes back to the marker's own. Returns an error, or null.
export function rename(agents: Agents, id: string, raw: string, liveIds: string[]): [number, string | null] {
  const a = agents[id];
  if (!a) return [422, "the session has no marker, so it has no name to change"];
  const name = raw.trim().replace(/\s+/g, " ");
  const taken = liveIds.filter((i) => i !== id && agents[i]).map((i) => agents[i].name);
  if (!name) { a.name = defaultName(a.mark, taken); delete a.custom; return [200, null]; }
  if (name.length > 24 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’-]*$/u.test(name))
    return [400, "a name is 1 to 24 letters, numbers, spaces, hyphens, apostrophes or full stops, starting with a letter or number"];
  if (taken.some((t) => same(t, name))) return [409, `another open session is already called ${name}`];
  a.name = name; a.custom = true;
  return [200, null];
}

// A tab title with this session's marker and name in front. Only what the board put there is taken off.
// `label` is the project and role, for a session with a role (agent-names criterion 7).
export function tabTitle(title: string, a: Agent, label?: string): string {
  const m = MARKS.find((x) => title.startsWith(x));
  let rest = m ? title.slice(m.length).trimStart() : title;
  if (m) for (const n of [a.tab, a.name]) if (n && (rest === n || rest.startsWith(`${n} `))) { rest = rest.slice(n.length).trimStart(); break; }
  if (m) for (const l of [a.tabLabel, label]) if (l && (rest === `· ${l}` || rest.startsWith(`· ${l} `))) { rest = rest.slice(l.length + 2).trimStart(); break; }
  return `${a.mark} ${a.name}${label ? ` · ${label}` : ""} ${rest}`.trimEnd();
}

// The names file. Read again when something else changes it, such as an edit by hand.
export function store(path: string) {
  let agents: Agents = {}, key = "";
  const stamp = () => { try { const s = statSync(path); return `${s.size}:${s.mtimeMs}`; } catch { return ""; } };
  return {
    read(): Agents {
      const now = stamp();
      if (!now || now === key) return agents;
      try {
        const o = JSON.parse(readFileSync(path, "utf8"));
        agents = Object.fromEntries(Object.entries(o?.agents ?? {}).filter(([, a]: any) => MARKS.includes(a?.mark) && typeof a.name === "string" && a.name.trim() && typeof a.seenAt === "number")) as Agents;
      } catch {
        // Not readable: what is known is kept, and the file is put aside rather than written over.
        try { if (existsSync(path)) renameSync(path, `${path}.unreadable`); } catch {}
      }
      key = now;
      return agents;
    },
    write() {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ agents }, null, 2) + "\n");
      renameSync(tmp, path);
      key = stamp();
    },
  };
}
