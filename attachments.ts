// Reply attachments (design/concepts/reply-attachments.md): a file from the reply box is saved on
// the Mac, and its path goes into the reply for Claude to read.
import { chmodSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const MAX_ATTACHMENT = 10 * 1024 * 1024;
export const KEEP_MS = 7 * 86_400_000;

// Each accepted type, its extension, and the first bytes a file of that type starts with.
const TYPES: Record<string, { ext: string; is: (b: Uint8Array) => boolean }> = {
  "image/png": { ext: "png", is: (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  "image/jpeg": { ext: "jpg", is: (b) => starts(b, [0xff, 0xd8, 0xff]) },
  "image/gif": { ext: "gif", is: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  "image/webp": { ext: "webp", is: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  "application/pdf": { ext: "pdf", is: (b) => ascii(b, 0, "%PDF-") },
};
const starts = (b: Uint8Array, sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
const ascii = (b: Uint8Array, at: number, s: string) => b.length >= at + s.length && [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

// The extension for a body that is what its Content-Type says, or null (criterion 3).
export function sniff(contentType: string | null, body: Uint8Array): string | null {
  const t = TYPES[(contentType ?? "").split(";")[0].trim().toLowerCase()];
  return t && t.is(body) ? t.ext : null;
}

// Saves the file under `root` and returns its path (criterion 2).
export function save(root: string, ext: string, body: Uint8Array, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const day = join(root, `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`);
  mkdirSync(day, { recursive: true, mode: 0o700 });
  for (const d of [root, day]) chmodSync(d, 0o700);
  const path = join(day, `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${randomBytes(4).toString("hex")}.${ext}`);
  writeFileSync(path, body, { mode: 0o600, flag: "wx" });
  return path;
}

// Removes attachments older than 7 days, and date folders left empty (criterion 7).
export function prune(root: string, now = Date.now()) {
  let days: string[];
  try { days = readdirSync(root); } catch { return; }
  for (const d of days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    const dir = join(root, d);
    try {
      for (const f of readdirSync(dir)) {
        const path = join(dir, f);
        try { if (now - statSync(path).mtimeMs > KEEP_MS) unlinkSync(path); } catch {}
      }
      if (!readdirSync(dir).length) rmdirSync(dir);
    } catch {}
  }
}
