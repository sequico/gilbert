import assert from "node:assert/strict";
import { after, test } from "node:test";
import { freePort, jmapCall, responseOf } from "../testkit.js";

/**
 * Native Stalwart mail rules and sender lists in the mock (`x:MailRule`,
 * `x:BlockedSender`, `x:SafeSender`), the objects the native Filters surface
 * reads and writes. The mock follows Stalwart 1.2: rules are per account,
 * sender lists refuse edits and duplicates, and a rule without actions is
 * refused rather than stored.
 */
const PORT = await freePort();
process.env.MOCK_PORT = String(PORT);
process.env.MOCK_USER = "demo@example.com";
process.env.MOCK_PASS = "demo-password";

const mock = await import("./index.js");
const BASE = `http://127.0.0.1:${PORT}`;
const ACCOUNT = "a1";
const AUTH = `Basic ${Buffer.from("demo@example.com:demo-password").toString("base64")}`;
const USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"];

const jmap = (methodCalls: unknown[]) => jmapCall(BASE, AUTH, USING, methodCalls);

after(() => {
  (mock as { server?: { close(): void } }).server?.close();
});

test("a mail rule is created, read back, updated, ordered and destroyed", async () => {
  const created = await jmap([
    [
      "x:MailRule/set",
      {
        accountId: ACCOUNT,
        create: {
          r: {
            name: "Newsletters",
            isEnabled: true,
            position: 0,
            conditions: {
              matchAll: [
                { "@type": "From", operator: "contains", values: { news: true } },
              ],
              matchAny: [],
              matchNone: [],
            },
            actions: { moveTo: { news: true } },
          },
        },
      },
      "c",
    ],
  ]);
  const id = (responseOf(created, "c")[1].created as Record<string, { id: string }>).r!
    .id;
  assert.ok(id);

  const read = await jmap([["x:MailRule/get", { accountId: ACCOUNT, ids: null }, "g"]]);
  const rule = (responseOf(read, "g")[1].list as Array<Record<string, unknown>>).find(
    (r) => r.id === id,
  )!;
  assert.equal(rule.name, "Newsletters");
  assert.equal(rule.isEnabled, true);

  const updated = await jmap([
    [
      "x:MailRule/set",
      { accountId: ACCOUNT, update: { [id]: { isEnabled: false, position: 3 } } },
      "u",
    ],
  ]);
  assert.deepEqual(responseOf(updated, "u")[1].updated, { [id]: null });

  const afterUpdate = await jmap([
    ["x:MailRule/get", { accountId: ACCOUNT, ids: [id] }, "g"],
  ]);
  assert.equal(
    (responseOf(afterUpdate, "g")[1].list as Array<Record<string, unknown>>)[0]!
      .isEnabled,
    false,
  );

  const empty = await jmap([
    [
      "x:MailRule/set",
      {
        accountId: ACCOUNT,
        create: { e: { name: "No action", conditions: {}, actions: {} } },
      },
      "e",
    ],
  ]);
  assert.equal(
    (responseOf(empty, "e")[1].notCreated as Record<string, { type: string }>).e!.type,
    "invalidProperties",
  );

  const invalidShapes = [
    {
      name: "Empty values",
      conditions: {
        matchAll: [{ "@type": "From", operator: "contains", values: {} }],
        matchAny: [],
        matchNone: [],
      },
      actions: { stopProcessing: true },
    },
    {
      name: "Reject plus move",
      conditions: {},
      actions: { reject: { reason: "No" }, moveTo: { inbox: true } },
    },
    {
      name: "Conflicting keywords",
      conditions: {},
      actions: { addKeywords: { work: true }, removeKeywords: { work: true } },
    },
  ];
  for (const [i, candidate] of invalidShapes.entries()) {
    const res = await jmap([
      ["x:MailRule/set", { accountId: ACCOUNT, create: { r: candidate } }, `i${i}`],
    ]);
    assert.equal(
      (responseOf(res, `i${i}`)[1].notCreated as Record<string, { type: string }>)!.r!
        .type,
      "invalidProperties",
      candidate.name,
    );
  }

  const invalidUpdate = await jmap([
    [
      "x:MailRule/set",
      {
        accountId: ACCOUNT,
        update: {
          [id]: { actions: { reject: { reason: "No" }, moveTo: { news: true } } },
        },
      },
      "iu",
    ],
  ]);
  assert.equal(
    (responseOf(invalidUpdate, "iu")[1].notUpdated as Record<string, { type: string }>)[
      id
    ]!.type,
    "invalidProperties",
  );

  const destroyed = await jmap([
    ["x:MailRule/set", { accountId: ACCOUNT, destroy: [id] }, "d"],
  ]);
  assert.deepEqual(responseOf(destroyed, "d")[1].destroyed, [id]);
});

test("sender lists add, reject duplicates, refuse edits and remove", async () => {
  const add = await jmap([
    [
      "x:BlockedSender/set",
      { accountId: ACCOUNT, create: { s: { address: "Spam@Example.com" } } },
      "c",
    ],
  ]);
  const entry = (
    responseOf(add, "c")[1].created as Record<string, { id: string; address: string }>
  ).s!;
  assert.equal(entry.address, "spam@example.com");

  const dup = await jmap([
    [
      "x:BlockedSender/set",
      { accountId: ACCOUNT, create: { s: { address: "spam@example.com" } } },
      "d",
    ],
  ]);
  assert.equal(
    (responseOf(dup, "d")[1].notCreated as Record<string, { type: string }>).s!.type,
    "alreadyExists",
  );

  for (const bad of ["@", "a@", "a@b@c"]) {
    const res = await jmap([
      [
        "x:BlockedSender/set",
        { accountId: ACCOUNT, create: { s: { address: bad } } },
        "b",
      ],
    ]);
    assert.equal(
      (responseOf(res, "b")[1].notCreated as Record<string, { type: string }>).s!.type,
      "invalidProperties",
    );
  }

  const readProps = await jmap([
    [
      "x:BlockedSender/get",
      { accountId: ACCOUNT, ids: [entry.id], properties: ["address"] },
      "g",
    ],
  ]);
  assert.deepEqual(
    (responseOf(readProps, "g")[1].list as Array<Record<string, unknown>>)[0],
    { id: entry.id, address: "spam@example.com" },
  );

  const edit = await jmap([
    [
      "x:BlockedSender/set",
      { accountId: ACCOUNT, update: { [entry.id]: { address: "other@example.com" } } },
      "u",
    ],
  ]);
  assert.equal(
    (responseOf(edit, "u")[1].notUpdated as Record<string, { type: string }>)[entry.id]!
      .type,
    "forbidden",
  );
  const missing = await jmap([
    [
      "x:BlockedSender/set",
      { accountId: ACCOUNT, update: { missing: { address: "x@example.com" } } },
      "m",
    ],
  ]);
  assert.equal(
    (responseOf(missing, "m")[1].notUpdated as Record<string, { type: string }>).missing!
      .type,
    "notFound",
  );

  const remove = await jmap([
    ["x:BlockedSender/set", { accountId: ACCOUNT, destroy: [entry.id] }, "x"],
  ]);
  assert.deepEqual(responseOf(remove, "x")[1].destroyed, [entry.id]);

  const safe = await jmap([
    [
      "x:SafeSender/set",
      { accountId: ACCOUNT, create: { s: { address: "@example.org" } } },
      "s",
    ],
  ]);
  assert.ok((responseOf(safe, "s")[1].created as Record<string, { id: string }>).s!.id);
});
