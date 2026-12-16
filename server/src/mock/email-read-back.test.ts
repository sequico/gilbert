import assert from "node:assert/strict";
import { after, test } from "node:test";
import { freePort, jmapCall, responseOf } from "../testkit.js";

/**
 * An Email read back after `Email/set`, and the account a change names.
 *
 * Two answers the mock owes the client: a message created from `bodyValues`
 * keeps its text body and preview on a later `Email/get`, and `Email/changes`
 * and `Email/query` report the account they were asked about rather than the
 * demo account's id beside every answer.
 */

const PORT = await freePort();
process.env.MOCK_PORT = String(PORT);
process.env.MOCK_USER = "demo@example.com";
process.env.MOCK_PASS = "demo-password";

const mock = await import("./index.js");

const BASE = `http://127.0.0.1:${PORT}`;
const ACCOUNT = "a1";
const AUTH = `Basic ${Buffer.from("demo@example.com:demo-password").toString("base64")}`;
const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];

const jmap = (methodCalls: unknown[]) => jmapCall(BASE, AUTH, USING, methodCalls);

test("a created Email reads back with its text body and a preview", async () => {
  const text = "The figures are agreed, and the schedule slips by a week.";
  const created = responseOf(
    await jmap([
      [
        "Email/set",
        {
          accountId: ACCOUNT,
          create: {
            p: {
              mailboxIds: { inbox: true },
              subject: "Preview",
              from: [{ email: "ada@example.org" }],
              to: [{ email: "bob@example.org" }],
              bodyStructure: { partId: "1", type: "text/plain", subParts: [] },
              bodyValues: {
                "1": { value: text, isEncodingProblem: false, isTruncated: false },
              },
            },
          },
        },
        "s",
      ],
    ]),
    "s",
  )[1];
  const emailId = (created.created as Record<string, { id: string }>).p?.id;
  assert.ok(emailId, "the message was created");

  const got = responseOf(
    await jmap([["Email/get", { accountId: ACCOUNT, ids: [emailId] }, "g"]]),
    "g",
  )[1];
  const email = (got.list as Array<Record<string, unknown>>)[0]!;
  assert.ok(
    (email.textBody as unknown[]).length > 0,
    "the body a caller supplied is in textBody",
  );
  assert.equal(email.preview, text.slice(0, 100), "and the preview opens the message");
});

test("Email/changes and Email/query name the account they were asked about", async () => {
  for (const call of [
    ["Email/changes", { accountId: "a3", sinceState: "0" }, "c"],
    ["Email/query", { accountId: "a3" }, "q"],
  ] as const) {
    const body = responseOf(await jmap([call]), call[2])[1] as { accountId: string };
    assert.equal(body.accountId, "a3", `${call[0]} answers with the account it read`);
  }
});

after(() => {
  (mock as { server?: { close(): void } }).server?.close();
});
