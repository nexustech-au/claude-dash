// Session starting criterion 15b (design/concepts/session-starting.md): a worktree only where you
// have trusted the folder, or one above it, as ~/.claude.json records it.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { trusted } from "../server.ts";

const config = (projects: any) => { const p = join(mkdtempSync(join(tmpdir(), "trust-")), ".claude.json"); writeFileSync(p, JSON.stringify({ projects })); return p; };

test("a trusted folder, or one under a trusted folder, is trusted", () => {
  const c = config({ "/src/app": { hasTrustDialogAccepted: true }, "/src/other": { hasTrustDialogAccepted: false } });
  expect(trusted("/src/app", c)).toBe(true);
  expect(trusted("/src/app/", c)).toBe(true);
  expect(trusted("/src/app/packages/web", c)).toBe(true);
  expect(trusted("/src/other", c)).toBe(false);
  expect(trusted("/src", c)).toBe(false);
  expect(trusted("/elsewhere", c)).toBe(false);
});

test("a missing or unreadable config trusts nothing", () => {
  expect(trusted("/src/app", join(tmpdir(), "no-such-claude.json"))).toBe(false);
  const p = join(mkdtempSync(join(tmpdir(), "trust-")), ".claude.json"); writeFileSync(p, "{ not json");
  expect(trusted("/src/app", p)).toBe(false);
});
