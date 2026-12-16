import assert from "node:assert/strict";
import { after, test } from "node:test";
import { freePort, jmapCall, responseOf } from "../testkit.js";

/**
 * Stalwart's `MDN/send` refuses a message that did not request a receipt, and
 * the mock reproduces that refusal (`MdnStatus::new` in `send.rs`).
 */
const PORT = await freePort();
process.env.MOCK_PORT = String(PORT);
process.env.MOCK_USER = "demo@example.com";
process.env.MOCK_PASS = "demo-password";

const mock = await import("./index.js");
const BASE = `http://127.0.0.1:${PORT}`;
const ACCOUNT = "a1";
const AUTH = `Basic ${Buffer.from("demo@example.com:demo-password").toString("base64")}`;
const USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
  "urn:ietf:params:jmap:mdn",
];

const jmap = (methodCalls: unknown[]) => jmapCall(BASE, AUTH, USING, methodCalls);

after(() => {
  (mock as { server?: { close(): void } }).server?.close();
});

test("MDN/send refuses an email that requested no receipt", async () => {
  const found = await jmap([
    [
      "Email/query",
      { accountId: ACCOUNT, filter: { inMailbox: "inbox" }, limit: 1 },
      "q",
    ],
  ]);
  const emailId = (responseOf(found, "q")[1].ids as string[])[0]!;
  const identities = await jmap([
    ["Identity/get", { accountId: ACCOUNT, ids: null }, "i"],
  ]);
  const identityId = (responseOf(identities, "i")[1].list as Array<{ id: string }>)[0]!
    .id;
  const res = await jmap([
    [
      "MDN/send",
      {
        accountId: ACCOUNT,
        identityId,
        send: {
          m: {
            forEmailId: emailId,
            disposition: {
              actionMode: "manual-action",
              sendingMode: "mdn-sent-manually",
              type: "displayed",
            },
          },
        },
        onSuccessUpdateEmail: { "#m": { "keywords/$mdnsent": true } },
      },
      "s",
    ],
  ]);
  const notSent = responseOf(res, "s")[1].notSent as Record<string, { type: string }>;
  assert.equal(notSent.m!.type, "notFound");
});
