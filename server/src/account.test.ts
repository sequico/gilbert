import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type {
  AppPasswordRow,
  SecurityState,
  SessionList,
  SessionSummary,
} from "./shared/accountSecurity.js";
import { freePort, jsonCall, jsonCallAs, postWith } from "./testkit.js";

/**
 * End-to-end self-service credential flows against the mock, which enforces
 * the same rules a real 0.16 server does: the current password is checked,
 * password policy is applied, and once 2FA is on every request wants a fresh
 * TOTP code — except one authenticating with an app password.
 */

const PORT = await freePort();
process.env.MOCK_PORT = String(PORT);
process.env.MOCK_USER = "demo@example.com";
process.env.MOCK_PASS = "demo-password";
process.env.STALWART_URL = `http://127.0.0.1:${PORT}`;
process.env.APP_SECRET = "test-secret-for-account-flows";

const mock = await import("./mock/index.js");
const { createApp } = await import("./app.js");
const { parseOtpauthUrl, totpCode } = await import("./totp.js");

const app = createApp();

const HEADERS = { "content-type": "application/json", "x-requested-with": "gilbert" };

// The parsed JSON body: `ReturnType<typeof JSON.parse>` keeps it opaque
// (JSON.parse returns `any`) without spelling `any` out.
type Body = ReturnType<typeof JSON.parse>;

const call = jsonCall<Body>(app, HEADERS);

const post = postWith(call);

const callAs = jsonCallAs<Body>(app, HEADERS);

/*
 * The same call with a session named per request: with no cookie at all, and
 * with a second session (an app-password sign-in while 2FA is on) beside the
 * suite's signed-in one.
 */
const as = (cookie: string, path: string, init: RequestInit = {}) =>
  callAs(path, cookie, init);

const anonymous = (path: string, init: RequestInit = {}) => as("", path, init);

const postAnonymous = postWith(anonymous);

before(async () => {
  const res = await post("/api/auth/login", {
    username: "demo@example.com",
    password: "demo-password",
  });
  assert.equal(res.status, 200, "login should succeed against the mock");
});

after(() => {
  (mock as { server?: { close(): void } }).server?.close();
});

/**
 * Stalwart advertises `urn:stalwart:jmap` only per-account, never in the
 * session-level capabilities. Looking for it at the top level alone reported
 * every real 0.16 server as older than 0.16 — and now that the same check
 * decides whether a sign-in is allowed at all, that mistake would lock
 * everyone out rather than merely misroute credentials.
 */
test("the session is accepted on a server that advertises the registry per-account", async () => {
  const res = await call("/api/auth/session");
  assert.equal(res.status, 200);
  assert.equal(res.body.gilbert.server.edition, "oss");
  assert.equal(
    res.body.capabilities["urn:stalwart:jmap"],
    undefined,
    "not where a client would first look",
  );
  assert.ok(
    "urn:stalwart:jmap" in res.body.primaryAccounts,
    "but here, as on a real server",
  );
});

test("the registry reports an account with nothing set up yet", async () => {
  const res = await call("/api/account/security");
  assert.equal(res.status, 200);
  assert.equal(res.body.otpEnabled, false);
  assert.deepEqual(res.body.appPasswords, []);
});

test("app passwords are created, listed once with their secret, and revoked", async () => {
  const created = await post("/api/account/app-passwords", {
    description: "Thunderbird",
    current: "demo-password",
  });
  assert.equal(created.status, 200);
  assert.match(
    created.body.secret,
    /^\$app\$/,
    "the server's generated secret is returned",
  );
  assert.ok(created.body.id);

  const list = await call("/api/account/security");
  assert.equal(list.body.appPasswords.length, 1);
  assert.equal(list.body.appPasswords[0].description, "Thunderbird");
  assert.equal(
    list.body.appPasswords[0].secret,
    undefined,
    "the secret is never listed again",
  );

  const revoked = await post("/api/account/app-passwords/revoke", {
    id: created.body.id,
  });
  assert.equal(revoked.status, 200);
  assert.deepEqual((await call("/api/account/security")).body.appPasswords, []);
});

test("an app password needs a name", async () => {
  const res = await post("/api/account/app-passwords", {
    description: "   ",
    current: "demo-password",
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "missing_fields");
});

test("an app password needs the account's current password", async () => {
  // Business logic review finding: minting a standing credential that skips
  // 2FA and outlives a plain password change must not be one unauthenticated
  // call away from a session that is merely open — it is asked for again,
  // the same way disabling 2FA is.
  const missing = await post("/api/account/app-passwords", {
    description: "No password",
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, "missing_fields");

  const wrong = await post("/api/account/app-passwords", {
    description: "Wrong password",
    current: "not-my-password",
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, "wrong_password");

  const list = await call("/api/account/security");
  assert.deepEqual(
    list.body.appPasswords,
    [],
    "no app password was minted for either refused attempt",
  );
});

test("the wrong current password is refused with the server's reason", async () => {
  const res = await post("/api/account/password", {
    current: "not-my-password",
    next: "a-much-longer-password",
  });
  assert.equal(res.status, 403);
  assert.match(res.body.message, /Current secret is incorrect/);
});

test("the server's password policy is surfaced verbatim", async () => {
  const res = await post("/api/account/password", {
    current: "demo-password",
    next: "short",
  });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /at least 8 characters/);
});

test("a password unchanged from the old one is rejected before we ask upstream", async () => {
  const res = await post("/api/account/password", {
    current: "demo-password",
    next: "demo-password",
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "unchanged");
});

test("changing the password keeps this session working", async () => {
  const res = await post("/api/account/password", {
    current: "demo-password",
    next: "a-brand-new-password",
  });
  assert.equal(res.status, 200);
  // The stored credential was re-sealed, so the next proxied call still passes
  // upstream authentication with the new password.
  assert.equal((await call("/api/auth/session")).status, 200);
  assert.equal((await call("/api/account/security")).status, 200);
});

test("two-factor enrolment is not offered", async () => {
  assert.equal((await post("/api/account/2fa/begin", {})).status, 404);
  assert.equal((await post("/api/account/2fa/enable", {})).status, 404);
});

test("with 2FA on, a password change needs the current code, and disabling restores the session", async () => {
  const created = await post("/api/account/app-passwords", {
    description: "2FA session",
    current: "a-brand-new-password",
  });
  assert.equal(created.status, 200);
  const otp =
    "otpauth://totp/gilbert:demo%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=gilbert";
  (mock as { account: { otpUrl: string | null } }).account.otpUrl = otp;
  const viaApp = await postAnonymous("/api/auth/login", {
    username: "demo@example.com",
    password: created.body.secret,
  });
  assert.equal(viaApp.status, 200, "an app password signs in while 2FA is on");
  const twoFactorCookie = viaApp.cookie;

  const state = await as(twoFactorCookie, "/api/account/security");
  assert.equal(
    state.status,
    200,
    "the app-password session still authenticates upstream",
  );
  assert.equal(state.body.otpEnabled, true);
  assert.equal(state.body.appPasswords.length, 1);

  const params = parseOtpauthUrl(otp);
  assert.ok(params);

  const withoutCode = await as(twoFactorCookie, "/api/account/password", {
    method: "POST",
    body: JSON.stringify({
      current: "a-brand-new-password",
      next: "yet-another-password",
    }),
  });
  assert.equal(withoutCode.status, 403);
  assert.match(withoutCode.body.message, /OTP code is required/);

  const changed = await as(twoFactorCookie, "/api/account/password", {
    method: "POST",
    body: JSON.stringify({
      current: "a-brand-new-password",
      next: "yet-another-password",
      otpCode: totpCode(params),
    }),
  });
  assert.equal(changed.status, 200);
  assert.equal(
    (await as(twoFactorCookie, "/api/account/security")).status,
    200,
    "an app-password session survives the password change on its app password",
  );

  const wrongCode = await as(twoFactorCookie, "/api/account/app-passwords", {
    method: "POST",
    body: JSON.stringify({
      description: "Wrong code",
      current: "yet-another-password",
      otpCode: "000000",
    }),
  });
  assert.equal(wrongCode.status, 401);

  const withCode = await as(twoFactorCookie, "/api/account/app-passwords", {
    method: "POST",
    body: JSON.stringify({
      description: "Second app",
      current: "yet-another-password",
      otpCode: totpCode(params),
    }),
  });
  assert.equal(withCode.status, 200);
  assert.match(withCode.body.secret, /^\$app\$/);

  const res = await as(twoFactorCookie, "/api/account/2fa/disable", {
    method: "POST",
    body: JSON.stringify({
      current: "yet-another-password",
      code: totpCode(params),
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(
    (await as(twoFactorCookie, "/api/account/security")).body.otpEnabled,
    false,
  );
  const relogin = await post("/api/auth/login", {
    username: "demo@example.com",
    password: "yet-another-password",
  });
  assert.equal(relogin.status, 200, "the suite's session signs in with the new password");
});

test("credential endpoints reject unauthenticated callers", async () => {
  assert.equal((await anonymous("/api/account/security")).status, 401);
  assert.equal(
    (await postAnonymous("/api/account/password", { current: "a", next: "b" })).status,
    401,
  );
  assert.equal(
    (
      await postAnonymous("/api/account/2fa/disable", {
        current: "a",
        code: "123456",
      })
    ).status,
    401,
  );
});

/**
 * A sign-in carrying a two-factor code that the server rejects is almost never
 * "wrong password". Stalwart accepts TOTP only through an OAuth flow and offers
 * no password grant, so the concatenated form Gilbert sends cannot work — and
 * saying "invalid credentials" sends the user to check a password that is fine.
 *
 * Reported as #75: 2FA sign-in failed with a bare 401 while an app password
 * worked, which is Stalwart's documented route and gave no hint of itself.
 */
test("a rejected sign-in carrying a TOTP code explains itself", async () => {
  const res = await postAnonymous("/api/auth/login", {
    username: "demo@example.com",
    password: "demo-password",
    totp: "123456",
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, "totp_unsupported", "not the generic invalid_credentials");
  assert.match(res.body.message, /app password/i, "points at the route that does work");
  assert.match(res.body.message, /probably fine/i, "does not blame the password");
});

test("a rejected sign-in without a code is still a plain credential failure", async () => {
  // The explanation must not leak onto ordinary typos.
  const res = await postAnonymous("/api/auth/login", {
    username: "demo@example.com",
    password: "wrong",
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, "invalid_credentials");
});

/**
 * The two answers the client's security page reads.
 *
 * The page reads these fields by name through a cast — `apiFetch<SessionList>`
 * checks nothing at runtime — so a field the server stopped sending is a row
 * that renders blank rather than an error anybody sees. The shapes themselves
 * are `@gilbert/shared/accountSecurity`, and these key lists are spelled as
 * records over those types: a field added on either side stops this file
 * compiling until the answer carries it too.
 */
const SUMMARY_FIELDS: Record<keyof SessionSummary, true> = {
  id: true,
  username: true,
  createdAt: true,
  lastSeenAt: true,
  expiresAt: true,
  remember: true,
  userAgent: true,
  ip: true,
};

const SECURITY_FIELDS: Record<keyof SecurityState, true> = {
  otpEnabled: true,
  appPasswords: true,
};

const APP_PASSWORD_FIELDS: Record<keyof AppPasswordRow, true> = {
  id: true,
  description: true,
  createdAt: true,
  expiresAt: true,
};

test("the session list carries the fields the security page reads", async () => {
  const res = await call("/api/auth/sessions");
  assert.equal(res.status, 200);
  const list = res.body as SessionList;
  assert.deepEqual(Object.keys(list).sort(), ["current", "sessions"]);
  assert.ok(list.sessions.length > 0, "the caller's own session is in the list");
  for (const row of list.sessions) {
    assert.deepEqual(Object.keys(row).sort(), Object.keys(SUMMARY_FIELDS).sort());
  }
});

test("the security answer carries the fields the security page reads", async () => {
  const res = await call("/api/account/security");
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), Object.keys(SECURITY_FIELDS).sort());
  for (const row of (res.body as SecurityState).appPasswords) {
    assert.deepEqual(Object.keys(row).sort(), Object.keys(APP_PASSWORD_FIELDS).sort());
  }
});
