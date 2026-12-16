import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { freePort, jsonCallAs, loginWith } from "./testkit.js";

/**
 * The admin Users surface (ADR 0001): the directory
 * enumeration returns individual accounts only (groups filtered out by the
 * Principal/query type filter), the impersonation probe says whether this
 * session may act, and non-admins get 403.
 */

const PORT = await freePort();
process.env.MOCK_PORT = String(PORT);
process.env.MOCK_USER = "demo@example.com";
process.env.MOCK_PASS = "demo-password";
process.env.MOCK_TARGET_USER = "bob@example.com";
process.env.MOCK_TARGET_PASS = "bob-password";
process.env.STALWART_URL = `http://127.0.0.1:${PORT}`;
process.env.APP_SECRET = "test-secret-for-admin-users";
process.env.LOGIN_RATE_LIMIT = "10000";

const ADMIN = "demo@example.com";
const ADMIN_PASS = "demo-password";
const BOB = "bob@example.com";
const BOB_PASS = "bob-password";

const mock = await import("./mock/index.js");
const { createApp } = await import("./app.js");

const app = createApp();
const HEADERS = { "content-type": "application/json", "x-requested-with": "gilbert" };

const call = jsonCallAs(app, HEADERS);

const login = loginWith(call);

let adminCookie = "";

before(async () => {
  const res = await login(ADMIN, ADMIN_PASS);
  assert.equal(res.status, 200, "admin login should succeed against the mock");
  adminCookie = res.cookie;
});

after(() => {
  (mock as { server?: { close(): void } }).server?.close();
});

test("a non-admin cannot list users", async () => {
  const bob = await login(BOB, BOB_PASS);
  assert.equal(bob.status, 200);
  const res = await call("/api/admin/users", bob.cookie);
  assert.equal(res.status, 403);
});

test("the directory enumeration returns individual accounts, groups excluded", async () => {
  const res = await call("/api/admin/users", adminCookie);
  assert.equal(res.status, 200);
  const body = res.body as {
    users: Array<{ id: string; name: string }>;
    enumeration: boolean;
    canImpersonate: boolean;
  };
  assert.equal(body.enumeration, true);
  assert.ok(Array.isArray(body.users) && body.users.length > 0);
  const names = body.users.map((u) => u.name);
  assert.ok(
    names.includes("ada@example.org"),
    "an individual principal from the mock directory is listed",
  );
  assert.ok(
    !names.includes("team@example.org"),
    "group principals are filtered out by the type filter",
  );
  for (const name of names)
    assert.ok(name.includes("@"), `every listed user is an address: ${name}`);
});

test("the impersonation probe reports a session that may act on accounts", async () => {
  const res = await call("/api/admin/users", adminCookie);
  const body = res.body as {
    impersonation: "ok" | "denied" | "unknown";
  };
  assert.equal(body.impersonation, "ok");
});

test("a 403 refusal on the probe reads as denied, not unknown", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const auth =
      new Headers(init?.headers).get("authorization") ??
      (input instanceof Request ? input.headers.get("authorization") : null) ??
      "";
    const basic = auth.startsWith("Basic ")
      ? Buffer.from(auth.slice("Basic ".length), "base64").toString("utf8")
      : "";
    if (url.endsWith("/.well-known/jmap") && basic.includes("%")) {
      return new Response(JSON.stringify({ type: "about:blank", status: 403 }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const res = await call("/api/admin/users", adminCookie);
    assert.equal(res.status, 200);
    assert.equal((res.body as { impersonation: string }).impersonation, "denied");
  } finally {
    globalThis.fetch = realFetch;
  }
});
