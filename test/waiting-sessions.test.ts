// Sessions waiting on something the board must show: attention-classification 2d,
// session-discovery 14 and 14a, question-answering 1c, http-api 7e.
import { expect, test } from "bun:test";
import { attention, startingCandidates, unansweredFlags } from "../server.ts";

const d = { tickets: [] } as any;

test("attention 2d: an open request is asked you, even while busy", () => {
  expect(attention("busy", d, true, true)).toBe("asked you");
  expect(attention("idle", d, true, true)).toBe("asked you");
  expect(attention("busy", d, true, false)).toBe("working");
  expect(attention("busy", d, false, true)).toBe("closed");
});

test("discovery 14: a key file with no registry entry is a candidate", () => {
  const names = [
    "100.json", "100.aaaa.key",   // registered: not starting
    "200.bbbb.key",               // starting
    "300.json",                   // no key at all
    "400.cccc.key", "400.json.tmp", // a temporary file is not an entry
    "notes.txt", "x.key",
  ];
  expect(startingCandidates(names).sort()).toEqual([200, 400]);
});

test("question-answering 1c and http-api 7e: what a waiting session gets when nothing is shown", () => {
  const waiting = (waitingFor?: string) => ({ status: "waiting", waitingFor });
  expect(unansweredFlags(waiting("input needed"), {})).toEqual({ menuUnread: true });
  expect(unansweredFlags(waiting("input needed"), { inputRequest: true })).toEqual({});
  expect(unansweredFlags(waiting("input needed"), { menu: true })).toEqual({});
  expect(unansweredFlags(waiting("permission prompt"), {})).toEqual({ unanswerable: true });
  expect(unansweredFlags(waiting("permission prompt"), { permission: true })).toEqual({});
  expect(unansweredFlags(waiting("sandbox request"), {})).toEqual({ unanswerable: true });
  expect(unansweredFlags(waiting(undefined), {})).toEqual({ unanswerable: true });
  expect(unansweredFlags({ status: "idle" }, {})).toEqual({});
  expect(unansweredFlags({ status: "busy" }, {})).toEqual({});
});
