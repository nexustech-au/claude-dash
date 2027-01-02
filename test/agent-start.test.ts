// HTTP API criteria 8 to 8c (design/concepts/http-api.md): who may use a write route.
import { expect, test } from "bun:test";
import { guardVerdict } from "../server.ts";

const host = "127.0.0.1:7377";

test("the dashboard page may write to every write route (criterion 8)", () => {
  expect(guardVerdict({ host, origin: "http://127.0.0.1:7377" }, false, 7377)).toBe("page");
  expect(guardVerdict({ host: "localhost:7377", origin: "http://localhost:7377" }, true, 7377)).toBe("page");
});

test("another origin, a missing origin or another host is refused (criterion 8)", () => {
  expect(guardVerdict({ host, origin: "http://evil.example" }, true, 7377)).toBeNull();
  expect(guardVerdict({ host, origin: "null" }, true, 7377)).toBeNull();
  expect(guardVerdict({ host }, false, 7377)).toBeNull();
  expect(guardVerdict({ host: "evil.example:7377", agentHeader: "agent" }, true, 7377)).toBeNull();
  expect(guardVerdict({ host: "evil.example:7377", origin: "http://127.0.0.1:7377" }, false, 7377)).toBeNull();
});

test("a local agent may start sessions, with the header and no origin (criterion 8a)", () => {
  expect(guardVerdict({ host, agentHeader: "agent" }, true, 7377)).toBe("agent");
  expect(guardVerdict({ host: "localhost:7377", agentHeader: "agent" }, true, 7377)).toBe("agent");
});

test("the agent header opens no other route, and a page cannot use it (criterion 8a)", () => {
  expect(guardVerdict({ host, agentHeader: "agent" }, false, 7377)).toBeNull();
  expect(guardVerdict({ host, agentHeader: "yes" }, true, 7377)).toBeNull();
  expect(guardVerdict({ host, origin: "http://evil.example", agentHeader: "agent" }, true, 7377)).toBeNull();
});
