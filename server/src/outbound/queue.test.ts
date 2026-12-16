import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowDoc } from "../shared/outbound.js";
import { at } from "../testkit.js";
import { todayQueue } from "./queue.js";

const now = new Date("2026-10-28T10:00:00Z");

const row = (over: Partial<RowDoc> = {}): RowDoc => ({
  version: 1,
  uid: "r1",
  campaignUid: "c1",
  e164: "+393331234567",
  extension: null,
  context: null,
  cardUid: null,
  state: "open",
  claim: null,
  nextCallAt: null,
  calls: [],
  trimmed: 0,
  createdAt: "2026-10-28T09:00:00Z",
  ...over,
});

const claim = (by: string, until: string) => ({ by, at: "2026-10-28T09:55:00Z", until });

test("the work that is late comes before the work without a date", () => {
  const late = row({ uid: "late", nextCallAt: "2026-10-28T09:00:00Z" });
  const free = row({ uid: "free", createdAt: "2026-10-20T09:00:00Z" });
  const { queue, due, upcoming } = todayQueue([free, late], { caller: "sam", now });
  assert.deepEqual(
    queue.map((r) => r.uid),
    ["late", "free"],
  );
  // A row with no date is due now, so both are work and neither is ahead.
  assert.equal(due, 2);
  assert.equal(upcoming, 0);
});

test("a row I have started comes first, so I can finish it", () => {
  const started = row({ uid: "started", claim: claim("sam", "2026-10-28T10:15:00Z") });
  const late = row({ uid: "late", nextCallAt: "2026-10-28T08:00:00Z" });
  const { queue } = todayQueue([late, started], { caller: "sam", now });
  assert.equal(at(queue, 0).uid, "started");
});

test("a row another caller holds is not offered, and is counted", () => {
  const theirs = row({ uid: "theirs", claim: claim("anna", "2026-10-28T10:15:00Z") });
  const { queue, heldByOthers } = todayQueue([theirs], { caller: "sam", now });
  assert.deepEqual(queue, []);
  assert.equal(heldByOthers, 1);
});

test("a claim that has lapsed is free again", () => {
  const abandoned = row({
    uid: "abandoned",
    claim: claim("anna", "2026-10-28T09:59:00Z"),
  });
  const { queue, heldByOthers } = todayQueue([abandoned], { caller: "sam", now });
  assert.deepEqual(
    queue.map((r) => r.uid),
    ["abandoned"],
  );
  assert.equal(heldByOthers, 0);
});

test("a call due later is not in Today, and is counted", () => {
  const later = row({ uid: "later", nextCallAt: "2026-10-29T09:00:00Z" });
  const { queue, upcoming } = todayQueue([later], { caller: "sam", now });
  assert.deepEqual(queue, []);
  assert.equal(upcoming, 1);
});

test("a claimed row due later is not offered as mine", () => {
  const claimedLater = row({
    uid: "claimed-later",
    claim: claim("sam", "2026-10-28T10:15:00Z"),
    nextCallAt: "2026-10-29T09:00:00Z",
  });
  const { queue, upcoming } = todayQueue([claimedLater], { caller: "sam", now });
  assert.deepEqual(queue, []);
  assert.equal(upcoming, 1);
});

test("a row that is settled is not work", () => {
  const done = row({ uid: "done", state: "done" });
  const result = todayQueue([done], { caller: "sam", now });
  assert.deepEqual(result.queue, []);
  assert.equal(result.due + result.upcoming + result.heldByOthers, 0);
});

test("the queue offers every row to work, and the count agrees with it", () => {
  const rows = Array.from({ length: 50 }, (_, index) =>
    row({ uid: `r${index}`, nextCallAt: `2026-10-28T0${index % 9}:00:00Z` }),
  );
  const { queue, due } = todayQueue(rows, { caller: "sam", now });
  assert.equal(queue.length, 50, "a list is not cut at a page nobody asked for");
  assert.equal(due, queue.length, "what the list shows is what the count says");
});
