// Conversation history: pages of a session's prompts and replies, read from its transcript
// backwards or forwards from a cursor, never the whole file. See design/concepts/conversation-history.md.
import { open } from "node:fs/promises";

export type Entry = { kind: "prompt" | "reply" | "tools" | "event" | "compacted"; at?: string; text: string; cut?: true };
export type Page = { entries: Entry[]; before?: string; after: string };

export class StaleCursor extends Error {}
export class BadCursor extends Error {}

export const PAGE = 40;
export const CHUNK = 1024 * 1024;
export const MAX_SCAN = 8 * 1024 * 1024;
export const MAX_TEXT = 50_000;
export const MAX_PAGE_TEXT = 500_000;
const COMPACT_CHARS = 300;

// The parts of a record an entry can come from, so a chunk's records are not all kept whole.
type Rec = { off: number; at?: string } & (
  | { kind: "prompt"; text: string }
  | { kind: "event"; text: string }
  | { kind: "compacted"; text: string }
  | { kind: "assistant"; msg?: string; blocks: ({ text: string } | { tool: string })[] }
);
type Built = Entry & { start: number; msg?: string; tools?: Map<string, number> };

const isNoise = (t: string) => !t.trim() || t.startsWith("<") || t.startsWith("Caveat:");

// One transcript line to what it adds to the conversation, or nothing (criteria 4 to 9).
export function record(line: string, off: number): Rec | undefined {
  let o: any;
  try { o = JSON.parse(line); } catch { return; }
  if (!o || typeof o !== "object" || o.isSidechain) return;
  const at = typeof o.timestamp === "string" ? o.timestamp : undefined;
  const c = o.message?.content;
  if (o.type === "user") {
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === "text").map((b: any) => String(b.text ?? "")).join("\n") : "";
    if (o.isCompactSummary) return { off, at, kind: "compacted", text: text.slice(0, COMPACT_CHARS) };
    if (o.isMeta) return;
    if (text.includes("<task-notification>")) {
      const summary = text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim();
      return { off, at, kind: "event", text: summary || "background task finished" };
    }
    const images = Array.isArray(c) ? c.filter((b: any) => b?.type === "image").length : 0;
    if (isNoise(text) && !(images && !text.trim())) return;
    const typed = text.replace(/<\/?pasted_content\b[^>]*>/g, "").trim();
    return { off, at, kind: "prompt", text: [typed, ...Array(images).fill("[image]")].filter(Boolean).join("\n") };
  }
  if (o.type === "assistant" && Array.isArray(c)) {
    const blocks: ({ text: string } | { tool: string })[] = [];
    for (const b of c) {
      if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) blocks.push({ text: b.text });
      else if (b?.type === "tool_use" && typeof b.name === "string") blocks.push({ tool: b.name });
    }
    if (blocks.length) return { off, at, kind: "assistant", msg: typeof o.message?.id === "string" ? o.message.id : undefined, blocks };
  }
}

// Records, oldest first, to entries (criteria 5 and 6).
export function build(recs: Rec[]): Built[] {
  const out: Built[] = [];
  for (const r of recs) {
    if (r.kind !== "assistant") { out.push({ kind: r.kind, at: r.at, text: r.text, start: r.off }); continue; }
    for (const b of r.blocks) {
      const last = out[out.length - 1];
      if ("tool" in b) {
        if (last?.kind === "tools") last.tools!.set(b.tool, (last.tools!.get(b.tool) ?? 0) + 1);
        else out.push({ kind: "tools", at: r.at, text: "", start: r.off, tools: new Map([[b.tool, 1]]) });
      } else if (last?.kind === "reply" && r.msg !== undefined && last.msg === r.msg) last.text += "\n\n" + b.text;
      else out.push({ kind: "reply", at: r.at, text: b.text, start: r.off, msg: r.msg });
    }
  }
  return out;
}

function finish(b: Built): Entry {
  let text = b.kind === "tools" ? [...b.tools!].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(", ") : b.text;
  const e: Entry = { kind: b.kind, text };
  if (b.at) e.at = b.at;
  if (text.length > MAX_TEXT) { e.text = text.slice(0, MAX_TEXT); e.cut = true; }
  return e;
}
const size = (b: Built) => Math.min(b.kind === "tools" ? 200 : b.text.length, MAX_TEXT);

export function parseCursor(c: string): { ino: number; off: number } {
  const m = c.match(/^(\d+):(\d+)$/);
  if (!m) throw new BadCursor("a cursor is <inode>:<offset>");
  return { ino: Number(m[1]), off: Number(m[2]) };
}

// Records in the complete lines of buf, which starts at byte `base` of the file.
function lines(buf: Buffer, base: number): Rec[] {
  const out: Rec[] = [];
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) break;
    const r = record(buf.toString("utf8", i, nl), base + i);
    if (r) out.push(r);
    i = nl + 1;
  }
  return out;
}

export async function readHistory(path: string, q: { before?: string; after?: string } = {}, giveWay: () => Promise<void> = () => new Promise((r) => setImmediate(r))): Promise<Page> {
  if (q.before !== undefined && q.after !== undefined) throw new BadCursor("give before or after, not both");
  const cur = q.before !== undefined ? parseCursor(q.before) : q.after !== undefined ? parseCursor(q.after) : undefined;
  const fh = await open(path, "r");
  try {
    const st = await fh.stat();
    const at = (off: number) => `${st.ino}:${off}`;
    const byte = async (off: number) => { const b = Buffer.alloc(1); await fh.read(b, 0, 1, off); return b[0]; };
    // Criterion 12: the cursor must name this file, inside it, at the start of a record.
    if (cur && (cur.ino !== st.ino || cur.off > st.size || (cur.off > 0 && (await byte(cur.off - 1)) !== 10)))
      throw new StaleCursor("the transcript has changed since this cursor was given");

    if (q.after !== undefined) return forward(cur!.off);

    // The end: the cursor, or the end of the last complete line (criterion 15).
    let end = cur ? cur.off : st.size;
    if (!cur && end > 0 && (await byte(end - 1)) !== 10) {
      let p = end;
      while (p > 0) {
        const from = Math.max(0, p - CHUNK), buf = Buffer.alloc(p - from);
        await fh.read(buf, 0, buf.length, from);
        const nl = buf.lastIndexOf(10);
        if (nl >= 0) { end = from + nl + 1; break; }
        p = from;
        if (!p) end = 0;
      }
    }

    // Backwards a chunk at a time, always to a line start, until a page is found (criteria 1, 2, 11).
    let start = end, recs: Rec[] = [], built: Built[] = [];
    while (start > 0) {
      let from = Math.max(0, start - CHUNK), buf = Buffer.alloc(start - from);
      await fh.read(buf, 0, buf.length, from);
      let nl = from > 0 ? buf.indexOf(10) : -1;
      // A line longer than a chunk: keep reading back until its start.
      while (from > 0 && nl < 0) {
        const f2 = Math.max(0, from - CHUNK), more = Buffer.alloc(from - f2);
        await fh.read(more, 0, more.length, f2);
        buf = Buffer.concat([more, buf]); from = f2;
        nl = from > 0 ? buf.indexOf(10) : -1;
      }
      const skip = from > 0 ? nl + 1 : 0;
      recs = lines(buf.subarray(skip), from + skip).concat(recs);
      start = from + skip;
      built = build(recs);
      if (built.length > PAGE || end - start >= MAX_SCAN) break;
      await giveWay();
    }
    let list = built, before: number | undefined = start > 0 ? start : undefined;
    // More than a page: the oldest may be only part of an entry, so the page starts after it.
    if (built.length > PAGE) { list = built.slice(-PAGE); before = list[0].start; }
    let total = 0, k = list.length;
    while (k > 0 && total + size(list[k - 1]) <= MAX_PAGE_TEXT) total += size(list[--k]);
    if (k === list.length && k > 0) k--; // always at least one entry
    if (k > 0) { list = list.slice(k); before = list[0].start; }
    const page: Page = { entries: list.map(finish), after: at(end) };
    if (before !== undefined) page.before = at(before);
    return page;

    // Forwards from the cursor to the end of the last complete line (criterion 3).
    async function forward(off: number): Promise<Page> {
      let pos = off, recs: Rec[] = [], built: Built[] = [], carry = Buffer.alloc(0), carryAt = off;
      while (pos < st.size && pos - off < MAX_SCAN) {
        const buf = Buffer.alloc(Math.min(CHUNK, st.size - pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const all = Buffer.concat([carry, buf.subarray(0, bytesRead)]), last = all.lastIndexOf(10);
        if (last >= 0) { recs = recs.concat(lines(all.subarray(0, last + 1), carryAt)); carry = all.subarray(last + 1); carryAt += last + 1; }
        else carry = all;
        built = build(recs);
        if (built.length > PAGE) break;
        await giveWay();
      }
      let list = built, after = carryAt;
      if (built.length > PAGE) { list = built.slice(0, PAGE); after = built[PAGE].start; }
      let total = 0, k = 0;
      while (k < list.length && total + size(list[k]) <= MAX_PAGE_TEXT) total += size(list[k++]);
      if (k === 0 && list.length) k = 1;
      if (k < list.length) { after = list[k].start; list = list.slice(0, k); }
      return { entries: list.map(finish), after: at(after) };
    }
  } finally {
    await fh.close();
  }
}
