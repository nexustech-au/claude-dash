// Reply attachments criteria 1 to 4 and 7 (design/concepts/reply-attachments.md).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KEEP_MS, prune, save, sniff } from "../attachments.ts";

const bytes = (...a: (number | string)[]) => new Uint8Array(a.flatMap((x) => typeof x === "string" ? [...x].map((c) => c.charCodeAt(0)) : [x]));
const PNG = bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0);
const GIF = bytes("GIF89a", 1, 0);
const WEBP = bytes("RIFF", 0, 0, 0, 0, "WEBPVP8 ");
const PDF = bytes("%PDF-1.7\n");

test("each accepted type is known by its first bytes (criteria 1 and 3)", () => {
  expect(sniff("image/png", PNG)).toBe("png");
  expect(sniff("image/jpeg", JPEG)).toBe("jpg");
  expect(sniff("image/gif", GIF)).toBe("gif");
  expect(sniff("image/webp", WEBP)).toBe("webp");
  expect(sniff("application/pdf", PDF)).toBe("pdf");
  expect(sniff("IMAGE/PNG; charset=binary", PNG)).toBe("png");
});

test("a type that is not accepted, or bytes that do not match, are refused (criterion 3)", () => {
  expect(sniff("image/png", JPEG)).toBeNull();
  expect(sniff("image/jpeg", PDF)).toBeNull();
  expect(sniff("text/plain", bytes("hello"))).toBeNull();
  expect(sniff("image/svg+xml", bytes("<svg/>"))).toBeNull();
  expect(sniff(null, PNG)).toBeNull();
  expect(sniff("image/png", bytes(0x89, "PN"))).toBeNull();
});

test("a file is saved by date and time, private, with no spaces in its path (criterion 2)", () => {
  const root = join(mkdtempSync(join(tmpdir(), "attach-")), "attachments");
  const path = save(root, "png", PNG, new Date(2027, 0, 3, 9, 5, 7));
  expect(path).toMatch(/\/attachments\/2027-01-03\/090507-[0-9a-f]{8}\.png$/);
  expect(path.slice(root.length)).not.toContain(" ");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(root, "2027-01-03")).mode & 0o777).toBe(0o700);
  expect(statSync(root).mode & 0o777).toBe(0o700);
  expect(save(root, "png", PNG, new Date(2027, 0, 3, 9, 5, 7))).not.toBe(path);
});

test("attachments older than 7 days go, with their empty folder (criterion 7)", () => {
  const root = mkdtempSync(join(tmpdir(), "attach-"));
  const now = Date.now();
  for (const [day, age] of [["2026-12-20", KEEP_MS + 60_000], ["2027-01-02", 60_000]] as const) {
    mkdirSync(join(root, day));
    const f = join(root, day, "a.png");
    writeFileSync(f, PNG);
    utimesSync(f, (now - age) / 1000, (now - age) / 1000);
  }
  writeFileSync(join(root, "not-a-day.txt"), "x");
  prune(root, now);
  expect(existsSync(join(root, "2026-12-20"))).toBe(false);
  expect(readdirSync(join(root, "2027-01-02"))).toEqual(["a.png"]);
  expect(existsSync(join(root, "not-a-day.txt"))).toBe(true);
  prune(join(root, "missing"), now);
});
