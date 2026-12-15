/**
 * A tiny in-memory JMAP server that mimics the subset of Stalwart that Gilbert
 * uses. For local development and demos only:  `npm run mock` then point the
 * server at it with STALWART_URL=http://127.0.0.1:8788 (user: demo / pass: demo).
 */

import { createHash, randomInt, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { adminPermissionMarkerOf } from "../configuration.js";
import { MASKED } from "../shared/accountSecurity.js";
import {
  FILENODE_CHANGES,
  FILENODE_GET,
  FILENODE_QUERY,
  FILENODE_SET,
} from "../shared/appFolder.js";
import { CAPABILITIES, STALWART_REGISTRY } from "../shared/capabilities.js";
import { fileNodeLocalKind, fileNodeWireKind } from "../shared/filenode.js";
import { GLOBAL_CONTACTS_BOOK_NAME } from "../shared/globalContacts.js";
import { localDateTime } from "../shared/localDateTime.js";
import { parseOtpauthUrl, verifyTotp } from "../totp.js";
import { holdUntilOf, NO_HOLD, undoStatusOf } from "./futurerelease.js";
import { demoSeedNodes } from "./knowledgeSeed.js";
import { demoOutboundNodes } from "./outboundSeed.js";
import {
  eventGetView,
  expandOccurrences,
  type Occurrence,
  occurrenceAt,
  occurrenceView,
  parseSyntheticId,
  splitOccurrencePatch,
  syntheticId,
} from "./recurrence.js";
import { type SIGNED_MESSAGES, signedMessage } from "./signedMessages.js";
import type { Obj } from "./types.js";

const PORT = Number(process.env.MOCK_PORT ?? 8788);
/**
 * Omit `urn:stalwart:jmap` from the session, so a sign-in can be tested
 * against a server Gilbert does not support. This is only that: the rest of
 * the mock still behaves like 0.16. Emulating 0.15 properly went with the
 * support for it.
 */
const NO_REGISTRY = process.env.MOCK_NO_REGISTRY === "1";
/** Answer FileNode reads as Stalwart 0.16 did, for the sign-in version probe. */
const FILE_NODE_V0 = process.env.MOCK_FILENODE_V0 === "1";
/**
 * Stalwart advertises FUTURERELEASE in the session but only honours it when
 * the MTA's own `futureRelease` setting is on -- and that setting defaults to
 * off, in which case the hold is dropped without a word and the message goes
 * out at once. Set MOCK_NO_FUTURE_RELEASE=1 to reproduce that trap.
 */
const NO_FUTURE_RELEASE = process.env.MOCK_NO_FUTURE_RELEASE === "1";
/**
 * Whether the mock keeps its demo traffic to itself.
 *
 * Two intervals write into the demo's accounts on their own: an inbox message
 * every two minutes so a push has something to announce, and a chat message per
 * group every thirty seconds so the chat rail has traffic. Both are for
 * `dev:mock`, and neither is something a server does -- which is why a test
 * that measures a write into an account sets `MOCK_NO_DEMO=1`: an interval
 * landing in the account while the measurement runs is traffic from outside the
 * thing under test.
 */
const NO_DEMO = process.env.MOCK_NO_DEMO === "1";
/** What the session advertises, matching Stalwart's own 30 days. */
const MAX_DELAYED_SEND = 86400 * 30;
/**
 * The mock's clock.
 *
 * Real time unless a test asks otherwise: `MOCK_NOW=<ISO instant>` at boot, or
 * `POST /mock/clock` (`{ now }` / `{ advanceMs }`) while it runs. Every stamp
 * the mock makes -- a node's `created`/`modified`, a message's `receivedAt`,
 * a submission's `sendAt` and the deadline behind its `undoStatus`, the `at`
 * of a chat document -- comes from here, so a test can put a schedule in the
 * past without waiting a minute for it, and watch a queued send become final.
 *
 * It is an offset against real time, not a frozen instant: with no override
 * the offset is zero, so nothing about the mock's timing differs from a plain
 * wall clock, and a moved clock still ticks. What it does not drive is the
 * mock's own demo intervals (the 30 s chat traffic, the 2 min inbox
 * injection): those stay real, because they are demo traffic rather than
 * anything a server does.
 */
const BOOT_NOW = Date.parse(process.env.MOCK_NOW ?? "");
let clockOffsetMs = Number.isNaN(BOOT_NOW) ? 0 : BOOT_NOW - Date.now();
/** The mock's notion of now, everywhere it stamps or compares a time. */
const now = () => Date.now() + clockOffsetMs;
const ACCOUNT = "a1";
/** How long a push subscription lives before the server drops it. */
const PUSH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** An account somebody has shared with the demo user. See the session below. */
const SHARED_ACCOUNT = "a2";
/** A group (team) mailbox the demo user is a member of. See the session below. */
const GROUP_ACCOUNT = "a3";
/** A second group (team) mailbox, so the chat switcher has two teams. */
const GROUP2_ACCOUNT = "a5";
/**
 * A second principal the mock knows, so the impersonation paths (ADR 0001)
 * have a target that is not the admin themselves. The mock has one data set
 * per principal; the target's account starts empty, like a fresh account's.
 */
const TARGET_ACCOUNT = "b1";
const TARGET_USER = process.env.MOCK_TARGET_USER ?? "bob@example.com";
const TARGET_PASS = process.env.MOCK_TARGET_PASS ?? "bob-password";
/**
 * The Master.
 *
 * A real installation names one Master account with its own address, its own
 * app password and a grant on each group it works in -- so its session shows
 * the group's account with `isPersonal: false`, exactly like a member's, and
 * its `myRights` on the group's mailboxes include `maySubmit` (live-verified on
 * 0.16.21, 2026-09-10). The mock reproduces both, because what the installation
 * writes on a group's behalf is derived from them: a fixture that forgot the
 * grant would leave every such write passing against nothing.
 *
 * `MOCK_AGENT_ADDRESS` and `MOCK_AGENT_PASSWORD` name the account; its app
 * passwords are minted through `x:AppPassword/set` like anybody's.
 */
export const AGENT_ADDRESS = process.env.MOCK_AGENT_ADDRESS ?? "gilbert@example.com";
export const AGENT_PASS = process.env.MOCK_AGENT_PASSWORD ?? "gilbert-password";
/** The Master's account: its configuration documents live here. */
const AGENT_ACCOUNT = "ag1";

const SHARED_CAPS: Obj = {
  [CAPABILITIES.mail]: {},
  [CAPABILITIES.submission]: {},
  [CAPABILITIES.vacation]: {},
  [CAPABILITIES.sieve]: {},
  [CAPABILITIES.calendars]: {},
  [CAPABILITIES.contacts]: {},
  [CAPABILITIES.principals]: {},
  [CAPABILITIES.quota]: {},
  [CAPABILITIES.filenode]: {},
};
const USER = process.env.MOCK_USER ?? "demo@example.com";
/**
 * The demo user is a Stalwart admin by default: `/api/account` reports the
 * admin marker in the resolved permission list, so the admin flag and the
 * administration surface are exercisable in dev:mock out of the box. Set
 * MOCK_ADMIN=0 for the non-admin case.
 *
 * The marker is the configured one — `adminPermissionMarkerOf`, the same
 * resolver the server compares a permission list against
 * (`isStalwartAdmin`, `upstream.ts`) — so a mock and a server given the same
 * `GILBERT_ADMIN_PERMISSION` agree on who is an administrator. The
 * impersonation right below is the fixture that rides along with it: a real
 * admin role bundles both (live-verified 2026-09-09).
 */
const MOCK_ADMIN = process.env.MOCK_ADMIN !== "0";
/** Exercise the guard that refuses to force another Gilbert admin (the
 *  target principal holds the admin marker too). */
const TARGET_IS_ADMIN = process.env.MOCK_TARGET_IS_ADMIN === "1";
/** A permission the target holds and a plain administrator does not (see `permissionsOf`). */
const TARGET_EXTRA_PERMISSION = process.env.MOCK_TARGET_EXTRA_PERMISSION ?? "";
/**
 * A principal the directory lists and the mock refuses to impersonate, named
 * by `MOCK_REFUSED_USER=carol@example.com`.
 *
 * The publish that writes the installation policy into every account walks
 * the directory and seals a session onto each one; an account the server will
 * not seal a session onto costs that account alone, leaving every other
 * publish written, and that branch is reachable only while the directory
 * holds such an account. Empty, the default, leaves the mock listing the
 * principals it will impersonate, because the admin-policy tests pin that
 * every listed account is reached -- a test that wants the refusal names the
 * address it stands in for.
 *
 * The refusal the mock answers is the 401 it answers for any composite it
 * will not seal (`resolveIdentity`), which the administrator's publish
 * reports as "no such account". A real 0.16.21 server refuses an
 * impersonation it will not grant with 403 (live-verified 2026-09-09 for a
 * group target, where the mock also answers 401, pinned by
 * `admin-group-labels.test.ts`). The live probe this owes: what a real server
 * answers for a listed individual it refuses, and whether that refusal is
 * distinguishable from the unknown-account one at all.
 */
const REFUSED_USER = process.env.MOCK_REFUSED_USER?.trim() ?? "";
/**
 * Whether this session may query the directory at all.
 *
 * A real 0.16 server gates `Principal/query` behind `allow_directory_query` or
 * the JmapPrincipalQuery permission (crates/jmap/src/principal/query.rs,
 * checked on source 2026-09-07) and refuses the request when the gate is
 * closed for the session, which is why a client degrades to typing an address
 * rather than failing the surface. A test that drives the mock in-process
 * closes it with `directoryGate.open = false`. A mock run leaves it open,
 * because the surfaces it stands in for need the directory.
 *
 * The live probe this owes: which of 400 and 403 a real server answers a
 * closed gate with, and whether the refusal is the whole request or one
 * refused method call. The client treats the two alike (`fetchDirectoryPrincipals`
 * in `server/src/upstream.ts` turns either into a denied read), so the mock
 * answers 403 and nothing turns on the difference.
 */
export const directoryGate = { open: true };

/**
 * The registry door, and what it costs a credential that may not open it.
 *
 * A real 0.16 server answers `x:Account/query` and `x:Account/get` only to a
 * principal holding `sysAccountGet`/`sysAccountQuery` (live, 2026-09-13: the
 * built-in User and Group roles carry neither, Tenant Administrator carries
 * both), and refuses with a **method-level** `forbidden` inside an HTTP 200.
 * A test closes the door with `accountRegistryGate.open = false`, which
 * reproduces the refusal so the fallback — the `@` picker's transcript — is
 * exercisable.
 */
const accountRegistryGate = { open: true };
/** The user-role permissions `/api/account` reports (ADR 0001). */
const USER_PERMISSIONS = ["jmapEmailGet", "sysAccountSettingsGet"];
/** The admin permission this process is configured on, read as the server reads it. */
const ADMIN_PERMISSION_MARKER = adminPermissionMarkerOf();
/**
 * What `/api/account` reports for a principal: the user-role list, plus the
 * admin marker and the rights the admin role bundles (live-verified
 * 2026-09-09: `impersonate` and `scimAccess` ride along with the marker).
 * Groups are never admins; the target principal holds
 * the marker only under MOCK_TARGET_IS_ADMIN=1.
 */
const permissionsOf = (username: string): string[] => {
  const admin =
    username === USER ? MOCK_ADMIN : username === TARGET_USER ? TARGET_IS_ADMIN : false;
  const base = admin
    ? [...USER_PERMISSIONS, ADMIN_PERMISSION_MARKER, "impersonate", "scimAccess"]
    : [...USER_PERMISSIONS];
  /*
   * A permission a plain administrator does not hold, for the case the admin
   * marker cannot describe: a target carrying a richer custom role. The route
   * that acts on another account compares the two lists (see `outranks` in
   * upstream.ts) and refuses the target that outranks the caller.
   */
  if (username === TARGET_USER && TARGET_EXTRA_PERMISSION)
    return [...base, TARGET_EXTRA_PERMISSION];
  return base;
};
/** Locale the fake directory reports for the account (POSIX style, as Stalwart does). */
const DIRECTORY_LOCALE = "en_US";
const PASS = process.env.MOCK_PASS ?? "demo";
/**
 * Credential state, mutable so the self-service flows can be exercised against
 * the mock the way they run against a real 0.16 server: the password changes,
 * 2FA starts demanding a code on every request, and app passwords keep working
 * without one. This is the demo principal's state; the target principal has
 * its own below. `principalState()` resolves whichever a request authenticated
 * as, keeping the demo principal's object identical to this export so tests
 * that read or write `account` keep working.
 */
export const account = {
  password: PASS,
  otpUrl: null as string | null,
  appPasswords: [] as Obj[],
};
/** The target principal's credential state; see `account`. */
export const targetAccount = {
  password: TARGET_PASS,
  otpUrl: null as string | null,
  appPasswords: [] as Obj[],
};
/** The Master's credential state; see `account`. */
export const agentAccount = {
  password: AGENT_PASS,
  otpUrl: null as string | null,
  appPasswords: [] as Obj[],
};

/**
 * The session state: what the session resource and the `sessionState` of a
 * response report. State that belongs to a data type lives in `typeStates`
 * below, because a client reads the two independently and a server keeps them
 * apart.
 */
const state = { n: 1 };

/**
 * State tokens, one per data type (and per `x:` registry type, keyed by its
 * method-name prefix), **per account**.
 *
 * A real 0.16 server keeps a state per `(account, type)`: `Email/get` and
 * `FileNode/get` hand back two unrelated tokens, a client watching mail never
 * sees its `Email` state move because somebody uploaded a file, and a write in
 * one account does not move the token another account of the same type reads.
 */
const typeStates = new Map<string, number>();
/** The account a request's state tokens are read and written under. */
const accountOf = (a: Obj): string => String(a.accountId ?? ACCOUNT);
/** One account's data-type state, without moving it. */
const stateOf = (accountId: string, type: string): string =>
  String(typeStates.get(`${accountId}\u0000${type}`) ?? 1);
/** Move one account's data-type state on by one. */
function bumpState(accountId: string, type: string): void {
  const key = `${accountId}\u0000${type}`;
  typeStates.set(key, (typeStates.get(key) ?? 1) + 1);
}

/* ---------- data ---------- */
/**
 * Push subscriptions, as a fresh account has none.
 *
 * One list for the whole installation rather than one per account, and the same
 * goes for `vacation` below — unlike every other list here, which
 * `...For(accountId)` reaches per account. Nothing in Gilbert asks for these
 * from an account other than the one it signed in as, so the difference is not
 * observable today; it becomes observable the moment something does, and the
 * two symptoms are the ceiling at `MAX_PUSH_SUBSCRIPTIONS` counting a second
 * account's subscriptions against the first, and an out-of-office set in one
 * account being read back from another. Correcting it is a per-account map and
 * a caller to exercise it, which is why it is written down here rather than
 * guessed at.
 *
 * shortcut: both are installation-wide; make them per account when a surface
 * reads either from an account other than the signed-in one.
 */
const pushSubscriptions: Obj[] = [];
/**
 * How many subscriptions one account may hold before a create is refused.
 *
 * Stalwart's [`max_subscriptions`] default, which its registry can change; 15
 * is what every deployment gets without saying otherwise, and it is the number
 * the client has to stay under while gilbertserver's own fan-out row for the
 * same account spends from it too.
 */
const MAX_PUSH_SUBSCRIPTIONS = 15;

/*
 * The names are Stalwart's own defaults, which follow the Exchange convention:
 * "Deleted Items" and "Sent Items", not "Trash" and "Sent". A list built
 * from the short forms reads differently here than in production -- "Empty
 * Trash" against the mock, "Empty Deleted Items" against a real server. The
 * role is what the client branches on; the name is only ever displayed, which
 * is exactly why it has to look right.
 */
const mailboxes: Obj[] = [
  mb("inbox", "Inbox", "inbox"),
  mb("drafts", "Drafts", "drafts"),
  mb("sent", "Sent Items", "sent"),
  mb("junk", "Junk Mail", "junk"),
  mb("trash", "Deleted Items", "trash"),
  mb("archive", "Archive", "archive"),
  mb("work", "Work", null),
  mb("work-inv", "Invoices", null, "work"),
  mb("news", "Newsletters", null),
];
function mb(
  id: string,
  name: string,
  role: string | null,
  parentId: string | null = null,
): Obj {
  return {
    id,
    name,
    parentId,
    role,
    sortOrder: 0,
    totalEmails: 0,
    unreadEmails: 0,
    totalThreads: 0,
    unreadThreads: 0,
    isSubscribed: true,
    myRights: {
      mayReadItems: true,
      mayAddItems: true,
      mayRemoveItems: true,
      maySetSeen: true,
      maySetKeywords: true,
      mayCreateChild: true,
      mayRename: true,
      mayDelete: true,
      maySubmit: true,
    },
  };
}

/**
 * Uploaded bytes, held per account: a real server scopes a `blobId` to the
 * account it was uploaded into, and a download that names another account's id
 * is not found there rather than served. One flat map served every blob to
 * anybody, so a request for another account's attachment succeeded here -- and
 * a test asserting that one account cannot read another's passed for the
 * wrong reason.
 */
const blobs = new Map<string, { type: string; data: Buffer }>();
const blobKey = (accountId: string, blobId: string) => `${accountId}\u0000${blobId}`;
function putBlob(accountId: string, data: Buffer | string, type: string): string {
  const id = `b${randomUUID().slice(0, 8)}`;
  blobs.set(blobKey(accountId, id), {
    type,
    data: Buffer.isBuffer(data) ? data : Buffer.from(data),
  });
  return id;
}
/** One account's blob, or nothing: the id means nothing outside the account. */
const blobOf = (accountId: unknown, blobId: unknown) =>
  blobs.get(blobKey(String(accountId), String(blobId)));

/**
 * A part of another blob, answered the way Stalwart answers an attachment.
 *
 * An attachment's `blobId` is a **section** of the message's own blob — an
 * offset range plus the transfer encoding of the part (`BlobId::new_section`,
 * `crates/email/src/message/body.rs`, v0.16.23) — and downloading it serves the
 * part decoded. This server holds no encoded raw message to cut a range out of,
 * so a section is the parent's id with `~<n>` beside it and the decoded bytes
 * stand beside it in the store. What it reproduces is the pair of answers the
 * code depends on: a section downloads as the part, and `FileNode/set` keeps
 * only the whole blob (see `wholeBlobId`), so a node pointed at a part serves
 * the entire message. `server/src/mock/attachment-section-blob.test.ts` pins
 * both.
 */
let sections = 1;
function putSection(
  accountId: string,
  parentId: string,
  data: Buffer | string,
  type: string,
): string {
  const id = `${parentId}~${sections++}`;
  blobs.set(blobKey(accountId, id), {
    type,
    data: Buffer.isBuffer(data) ? data : Buffer.from(data),
  });
  return id;
}

/** The blob an id names: a section id keeps only the blob it is a part of. */
const wholeBlobId = (id: string) => id.split("~")[0] ?? id;

const people = [
  ["Ada Lovelace", "ada@example.org"],
  ["Grace Hopper", "grace@example.org"],
  ["Linus Torvalds", "linus@kernel.example"],
  ["Margaret Hamilton", "margaret@nasa.example"],
  ["Alan Turing", "alan@bletchley.example"],
  ["GitHub", "noreply@github.example"],
  ["Stalwart Labs", "hello@stalw.art"],
  ["Weekly Digest", "digest@newsletter.example"],
  ["Finance Team", "finance@example.org"],
];
const subjects = [
  "Re: Q3 planning document",
  "Your invoice #4821 is ready",
  "Welcome to Stalwart!",
  "Lunch on Thursday?",
  "[PR] Fix push reconnect backoff",
  "Weekly digest: 12 new articles",
  "Photos from the hike",
  "Deployment window this weekend",
  "Contract draft v3 attached",
  "Can you review my slides?",
  "Reminder: dentist appointment",
  "Flight confirmation – BOS → SFO",
  "Team offsite agenda",
  "Re: Re: budget approval",
  "Security notice: new sign-in",
];
const emails: Obj[] = [];
let counter = 1;
/**
 * A real TNEF blob, built to the format description, so the winmail.dat
 * decoder has something to open that is not a hand-made fixture in its own
 * test file. Two files inside, one of them carrying a long name in the MAPI
 * stream behind an 8.3 title -- which is the case the decoder exists for.
 */
function winmailDat(): Buffer {
  const u16 = (v: number) => Buffer.from([v & 0xff, (v >> 8) & 0xff]);
  const u32 = (v: number) =>
    Buffer.from([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff]);
  const sum = (b: Buffer) => {
    let n = 0;
    for (const x of b) n = (n + x) & 0xffff;
    return n;
  };
  const attr = (level: number, id: number, data: Buffer) =>
    Buffer.concat([
      Buffer.from([level]),
      u32(id),
      u32(data.length),
      data,
      u16(sum(data)),
    ]);
  const asciiProp = (id: number, value: string) => {
    const bytes = Buffer.concat([Buffer.from(value, "latin1"), Buffer.from([0])]);
    const pad = Buffer.alloc((4 - (bytes.length % 4)) % 4);
    return Buffer.concat([
      u32(((id & 0xffff) << 16) | 0x001e),
      u32(bytes.length),
      bytes,
      pad,
    ]);
  };
  const mapi = (props: Buffer[]) => Buffer.concat([u32(props.length), ...props]);

  const renddata = Buffer.alloc(14);
  const title = (n: string) =>
    Buffer.concat([Buffer.from(n, "latin1"), Buffer.from([0])]);
  const notes = Buffer.from(
    "Numbers pulled from the mock, not from anywhere real.\n",
    "latin1",
  );
  const csv = Buffer.from("quarter,revenue\nQ1,120\nQ2,145\n", "latin1");

  return Buffer.concat([
    u32(0x223e9f78),
    u16(0x1234),
    attr(1, 0x00089006, u32(0x00010000)), // attTnefVersion
    attr(2, 0x00069002, renddata),
    attr(2, 0x00018010, title("QUARTE~1.CSV")),
    attr(
      2,
      0x00069005,
      mapi([
        asciiProp(0x3707, "Quarterly Revenue Final.csv"),
        asciiProp(0x370e, "text/csv"),
      ]),
    ),
    attr(2, 0x0006800f, csv),
    attr(2, 0x00069002, renddata),
    attr(2, 0x00018010, title("notes.txt")),
    attr(2, 0x0006800f, notes),
  ]);
}

/**
 * A really signed message, served as the raw blob a client verifies against.
 *
 * The signature is over exact bytes, so this deliberately does not go through
 * addEmail: that builds a message out of parts and would hand back a body it
 * had assembled rather than the one that was signed. Here the blob *is* the
 * fixture, byte for byte, and the JMAP metadata is arranged around it.
 *
 * `bodyStructure` says multipart/signed because that is what the client checks
 * before deciding to download anything -- a mock that omitted it would leave
 * the whole path unreachable while every stored byte was still correct.
 */
function addSignedEmail(o: {
  which: keyof typeof SIGNED_MESSAGES;
  from: [string, string];
  subject: string;
  daysAgo: number;
  mailbox: string;
  unread?: boolean;
}) {
  const id = `e${counter++}`;
  const raw = signedMessage(o.which);
  const received = new Date(now() - o.daysAgo * 86400_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const body = "The Analytical Engine has no pretensions whatever to originate anything.";
  const textBlob = putBlob(ACCOUNT, body, "text/plain");
  const e: Obj = {
    id,
    blobId: putBlob(ACCOUNT, raw, "message/rfc822"),
    threadId: `t${id}`,
    mailboxIds: { [o.mailbox]: true },
    keywords: o.unread ? {} : { $seen: true },
    size: raw.length,
    receivedAt: received,
    sentAt: received,
    messageId: [`${id}@mock`],
    inReplyTo: null,
    references: null,
    from: [{ name: o.from[0], email: o.from[1] }],
    to: [{ name: "Demo User", email: USER }],
    cc: null,
    bcc: null,
    replyTo: null,
    sender: null,
    subject: o.subject,
    hasAttachment: false,
    preview: body.slice(0, 120),
    textBody: [
      {
        partId: "1",
        blobId: textBlob,
        size: body.length,
        name: null,
        type: "text/plain",
        charset: "utf-8",
        disposition: null,
        cid: null,
      },
    ],
    htmlBody: [],
    attachments: [],
    bodyValues: { "1": { value: body, isEncodingProblem: false, isTruncated: false } },
    bodyStructure: {
      partId: null,
      blobId: null,
      size: raw.length,
      type: "multipart/signed",
      name: null,
      charset: null,
      disposition: null,
      cid: null,
      subParts: [
        {
          partId: "1",
          blobId: textBlob,
          size: body.length,
          type: "text/plain",
          name: null,
          charset: "utf-8",
          disposition: null,
          cid: null,
        },
        {
          partId: "2",
          blobId: null,
          size: 0,
          type: "application/x-pkcs7-signature",
          name: "smime.p7s",
          charset: null,
          disposition: "attachment",
          cid: null,
        },
      ],
    },
  };
  emails.push(e);
  return e;
}

/*
 * A marketing template of the shape #290 was reported against.
 *
 * Nothing in it is unusual — an outer 600px wrapper on `bgcolor="#ffffff"`, a
 * `<style>` block, a coloured call to action, a grey footer — and that is the
 * point. Every one of those is enough to make `htmlDeclaresColors` true, so a
 * mock without one could not show what "apply the theme to messages too" does
 * to the mail people actually receive: nothing at all.
 */
const STYLED_MARKETING_HTML = `<html><head><style>
  a { color:#1155CC; text-decoration:underline }
  .h { font-size:20px; color:#111111 }
</style></head><body style="margin:0;background-color:#f4f4f4">
<table width="100%" bgcolor="#f4f4f4" cellpadding="0" cellspacing="0"><tr><td align="center">
  <table width="600" bgcolor="#ffffff" cellpadding="0" cellspacing="0" style="background-color:#ffffff">
    <tr><td style="padding:24px"><p class="h">Your order is on its way</p>
      <p style="color:#333333">Thanks for shopping with us. Your parcel left the warehouse this morning.</p>
      <table cellpadding="0" cellspacing="0"><tr>
        <td bgcolor="#1155CC" style="border-radius:4px;padding:12px 20px">
          <a href="https://example.com/track" style="color:#FFFFFF;text-decoration:none">Track your parcel</a>
        </td></tr></table>
      <p style="color:#666666;font-size:12px">Order #4471 &middot; placed 2 September</p>
    </td></tr>
    <tr><td bgcolor="#222222" style="padding:16px;color:#dddddd;font-size:12px">
      You are receiving this because you bought something. <a href="https://example.com/x" style="color:#88bbff">Unsubscribe</a>
    </td></tr>
  </table>
</td></tr></table></body></html>`;

/**
 * The folders mail this account **wrote** sits in: no server received those, so
 * none of them carries a receiving server's verdict either.
 */
const WRITTEN_MAIL = new Set(["sent", "drafts", "g-sent"]);

function addEmail(o: {
  from: [string, string];
  to?: string;
  subject: string;
  daysAgo: number;
  mailbox: string;
  threadId?: string;
  unread?: boolean;
  flagged?: boolean;
  html?: boolean;
  styled?: boolean;
  attach?: boolean;
  winmail?: boolean;
  inReplyTo?: string;
  /** The list to push onto; the demo account's `emails` by default. */
  into?: Obj[];
  /** The account the message's blobs are held in; the demo account's by default. */
  account?: string;
}) {
  const id = `e${counter++}`;
  const account = o.account ?? ACCOUNT;
  const domain = o.from[1].slice(o.from[1].indexOf("@") + 1);
  const received = new Date(now() - o.daysAgo * 86400_000 - Math.random() * 3600_000 * 5)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const text = `Hi,\n\nThis is a sample message about "${o.subject}". It was generated by the Gilbert mock server so you can try the interface without a real mailbox.\n\nSome highlights:\n- Keyboard shortcuts (press ? )\n- Conversation view\n- Drag & drop to folders\n\nCheers,\n${o.from[0]}\n\n> On Monday, someone wrote:\n> This is the quoted part of an earlier message.\n> It should be collapsed by default.`;
  const html = `<html><body style="font-family:Arial"><p>Hi,</p><p>This is a <b>sample HTML message</b> about “${o.subject}”. It was generated by the Gilbert mock server.</p><ul><li>Keyboard shortcuts (press ?)</li><li>Conversation view</li><li><a href="https://stalw.art">Drag &amp; drop</a> to folders</li></ul><p><img src="https://example.com/tracker.gif" width="1" height="1" alt=""> <img src="cid:logo@mock" width="120" alt="logo"></p><p>Cheers,<br>${o.from[0]}</p><div class="gmail_quote">On Monday, someone wrote:<blockquote>This is the quoted part of an earlier message. It should be collapsed by default.</blockquote></div></body></html>`;
  const textBlob = putBlob(account, text, "text/plain");
  const shown = o.styled ? STYLED_MARKETING_HTML : html;
  const htmlBlob = putBlob(account, shown, "text/html");
  /* The message's own blob, made first: every part of it is a section of this. */
  const rawBlob = putBlob(
    account,
    `From: ${o.from[0]} <${o.from[1]}>\r\nTo: ${USER}\r\nSubject: ${o.subject}\r\nDate: ${received}\r\nMessage-ID: <${id}@mock>\r\n\r\n${text}`,
    "message/rfc822",
  );
  const attachments: Obj[] = [];
  if (o.attach) {
    attachments.push({
      partId: "3",
      blobId: putSection(account, rawBlob, "%PDF-1.4 mock", "application/pdf"),
      size: 48213,
      name: "contract-v3.pdf",
      type: "application/pdf",
      charset: null,
      disposition: "attachment",
      cid: null,
    });
    attachments.push({
      partId: "4",
      blobId: putSection(
        account,
        rawBlob,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
          "base64",
        ),
        "image/png",
      ),
      size: 68,
      name: "pixel.png",
      type: "image/png",
      charset: null,
      disposition: "attachment",
      cid: null,
    });
  }
  if (o.winmail) {
    const dat = winmailDat();
    attachments.push({
      partId: "6",
      blobId: putSection(account, rawBlob, dat, "application/ms-tnef"),
      size: dat.length,
      name: "winmail.dat",
      type: "application/ms-tnef",
      charset: null,
      disposition: "attachment",
      cid: null,
    });
  }
  if (o.html)
    attachments.push({
      partId: "5",
      blobId: putSection(
        account,
        rawBlob,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
          "base64",
        ),
        "image/png",
      ),
      size: 68,
      name: "logo.png",
      type: "image/png",
      charset: null,
      disposition: "inline",
      cid: "logo@mock",
    });
  const e: Obj = {
    id,
    blobId: rawBlob,
    threadId: o.threadId ?? `t${id}`,
    mailboxIds: { [o.mailbox]: true },
    keywords: {
      ...(o.unread ? {} : { $seen: true }),
      ...(o.flagged ? { $flagged: true } : {}),
    },
    size: 4000 + Math.floor(Math.random() * 20000),
    receivedAt: received,
    sentAt: received,
    messageId: [`${id}@mock`],
    inReplyTo: o.inReplyTo ? [o.inReplyTo] : null,
    references: o.inReplyTo ? [o.inReplyTo] : null,
    from: [{ name: o.from[0], email: o.from[1] }],
    to: [{ name: "Demo User", email: o.to ?? USER }],
    cc: null,
    bcc: null,
    replyTo: null,
    sender: null,
    subject: o.subject,
    hasAttachment: Boolean(o.attach),
    preview: text.slice(0, 120).replace(/\n/g, " "),
    textBody: [
      {
        partId: "1",
        blobId: textBlob,
        size: text.length,
        name: null,
        type: "text/plain",
        charset: "utf-8",
        disposition: null,
        cid: null,
      },
    ],
    htmlBody: o.html
      ? [
          {
            partId: "2",
            blobId: htmlBlob,
            size: shown.length,
            name: null,
            type: "text/html",
            charset: "utf-8",
            disposition: null,
            cid: null,
          },
        ]
      : [],
    attachments,
    bodyValues: {
      "1": { value: text, isEncodingProblem: false, isTruncated: false },
      ...(o.html
        ? {
            "2": { value: shown, isEncodingProblem: false, isTruncated: false },
          }
        : {}),
    },
    bodyStructure: {
      partId: null,
      blobId: null,
      size: 0,
      type: "multipart/mixed",
      name: null,
      charset: null,
      disposition: null,
      cid: null,
      subParts: [
        {
          partId: "1",
          blobId: textBlob,
          size: text.length,
          type: "text/plain",
          name: null,
          charset: "utf-8",
          disposition: null,
          cid: null,
        },
        ...(o.html
          ? [
              {
                partId: "2",
                blobId: htmlBlob,
                size: shown.length,
                type: "text/html",
                name: null,
                charset: "utf-8",
                disposition: null,
                cid: null,
              },
            ]
          : []),
        ...attachments,
      ],
    },
    "header:List-Unsubscribe:asURLs": o.from[1].includes("newsletter")
      ? [
          "mailto:unsub@newsletter.example?subject=unsubscribe",
          "https://newsletter.example/unsub",
        ]
      : null,
    /*
     * The receiving server's own verdict on a delivered message, which the
     * client's message view reads. Mail this account wrote never crossed a
     * boundary, so it carries none: there is no SPF, no DKIM and no DMARC for
     * the server to report on it. The signed fixture (`addSignedEmail`) is built
     * around its blob rather than here and carries neither.
     */
    "header:Authentication-Results:asText": WRITTEN_MAIL.has(o.mailbox)
      ? null
      : `mx.example.org;\r\n dkim=pass header.d=${domain} (test key; unprotected);\r\n spf=pass smtp.mailfrom=${o.from[1]}`,
    "header:X-Priority:asText": o.subject.startsWith("Security") ? "1 (Highest)" : null,
    // Stalwart's spam filter writes the SpamAssassin-shaped set at delivery, so
    // delivered mail carries it and mail this account wrote does not.
    "header:X-Spam-Status:asText":
      o.mailbox === "junk"
        ? "Yes, score=14.2 required=5.0 tests=[BAYES_99=3.5, URIBL_BLOCKED=2.7, HTML_IMAGE_ONLY=1.4, SUBJ_ALL_CAPS=1.2, FROM_FREEMAIL=0.4] autolearn=no"
        : o.mailbox === "inbox"
          ? "No, score=-1.8 required=5.0 tests=[BAYES_00=-1.9, DKIM_VALID=-0.7, SPF_PASS=-0.1, HTML_MESSAGE=0.9]"
          : null,
    /*
     * The filter's own model, where the installation has AI classification on:
     * the category it chose, then its explanation in parentheses. A message it
     * liked as much as one it did not, and neither on mail this account wrote.
     * The exact shape a live Stalwart writes here is an assumption this mock
     * makes (`spam-model-header.test.ts` pins it; the probe it owes is in
     * `gilbert-stalwart`).
     */
    "header:X-Spam-LLM:asText":
      o.mailbox === "junk"
        ? "Unsolicited (Promotes a product the reader never asked about)"
        : o.mailbox === "inbox"
          ? "LLM_HAM_HIGH (A reply in a thread the reader started)"
          : null,
  };
  (o.into ?? emails).push(e);
  return e;
}

/**
 * A raw message as the fields a JMAP filter and a mail view read.
 *
 * A server builds an Email object out of the message text; the mock needs the
 * part of that a filter matches on and a reader sees, and nothing more. This
 * reads unfolded RFC 5322 headers and one text body -- everything before a
 * message's first MIME boundary, or the first `text/plain` part when it
 * declares one.
 *
 * What it does not do, and a real server does: decode encoded words
 * (`=?utf-8?…?=`), decode a quoted-printable or base64 body, honour a
 * character set, walk nested parts, or recognise attachments (the importer
 * records none). A message written that way is imported here as its literal
 * bytes. A comma inside a quoted display name also splits the wrong way: the
 * address list is cut on commas alone.
 */
function parseRawMessage(raw: string): {
  subject: string | null;
  from: Obj[] | null;
  to: Obj[] | null;
  cc: Obj[] | null;
  messageId: string | null;
  text: string;
} {
  const [head = "", ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join("\n\n");
  const headers = new Map<string, string>();
  for (const line of head.split(/\r?\n/)) {
    const m = /^([!-9;-~]+):\s*(.*)$/.exec(line);
    if (m) {
      headers.set(m[1]!.toLowerCase(), m[2]!);
      continue;
    }
    // A folded continuation belongs to the header above it.
    const last = [...headers.keys()].pop();
    if (last && /^[ \t]/.test(line))
      headers.set(last, `${headers.get(last)} ${line.trim()}`);
  }
  const addresses = (value: string | undefined): Obj[] | null =>
    value === undefined
      ? null
      : value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => {
            const m = /^(.*)<([^>]*)>$/.exec(part);
            if (!m) return { name: null, email: part };
            const name = m[1]!.trim().replace(/^"|"$/g, "");
            return { name: name || null, email: m[2]!.trim() };
          });

  const type = headers.get("content-type") ?? "";
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  let text = body;
  if (boundary) {
    const part = body
      .split(`--${boundary}`)
      .slice(1)
      .find((p) => /^content-type:\s*text\/plain/im.test(p.trimStart()));
    text = (part ?? "").replace(/^[\s\S]*?\r?\n\r?\n/, "");
  }
  return {
    subject: headers.get("subject") ?? null,
    from: addresses(headers.get("from")),
    to: addresses(headers.get("to")),
    cc: addresses(headers.get("cc")),
    messageId: headers.get("message-id")?.replace(/^<|>$/g, "") ?? null,
    text: text.trimEnd(),
  };
}

// Seed
for (let i = 0; i < 45; i++) {
  const p = people[i % people.length]!;
  const subj = subjects[i % subjects.length]!;
  const e = addEmail({
    from: [p[0]!, p[1]!],
    subject: subj,
    daysAgo: i * 0.7,
    mailbox: i % 9 === 8 ? "news" : i % 11 === 10 ? "work" : "inbox",
    unread: i % 3 === 0,
    flagged: i % 7 === 0,
    html: i % 2 === 0,
    attach: i % 5 === 0,
  });
  if (i % 4 === 0) {
    // thread replies
    addEmail({
      from: ["Demo User", USER],
      to: p[1]!,
      subject: `Re: ${subj}`,
      daysAgo: i * 0.7 - 0.2,
      mailbox: "sent",
      threadId: e.threadId as string,
      inReplyTo: `${e.id}@mock`,
      html: true,
    });
    addEmail({
      from: [p[0]!, p[1]!],
      subject: `Re: ${subj}`,
      daysAgo: i * 0.7 - 0.4,
      mailbox: "inbox",
      threadId: e.threadId as string,
      unread: i % 8 === 0,
      inReplyTo: `${e.id}@mock`,
      html: i % 3 === 0,
    });
  }
}
addEmail({
  from: ["Shop Updates", "orders@example.com"],
  subject: "Your order is on its way",
  daysAgo: 0.3,
  mailbox: "inbox",
  html: true,
  styled: true,
});
addEmail({
  from: ["Demo User", USER],
  to: "ada@example.org",
  subject: "Draft: ideas for the retreat",
  daysAgo: 0.1,
  mailbox: "drafts",
  html: true,
}).keywords = { $draft: true, $seen: true };
addEmail({
  from: ["Spammy", "win@lottery.example"],
  subject: "You have WON!!!",
  daysAgo: 2,
  mailbox: "junk",
  unread: true,
});
addEmail({
  from: ["Outlook User", "sales@partner.example"],
  subject: "Q3 figures (sent from Outlook)",
  daysAgo: 1,
  mailbox: "inbox",
  unread: true,
  winmail: true,
});
addEmail({
  from: ["Finance Team", "finance@example.org"],
  subject: "Invoice 2201 approved",
  daysAgo: 1,
  mailbox: "work-inv",
  unread: true,
});
addEmail({
  from: ["Finance Team", "finance@example.org"],
  subject: "Invoice 2202 pending",
  daysAgo: 2,
  mailbox: "work-inv",
  unread: true,
});

/*
 * Three signed messages, so every branch of the signature banner can be seen
 * without staging a certificate authority. Read "A note" first: that pins Ada's
 * certificate, after which the other two have something to disagree with.
 */
addSignedEmail({
  which: "good",
  from: ["Ada Lovelace", "ada@example.com"],
  subject: "A note",
  daysAgo: 0.2,
  mailbox: "inbox",
  unread: true,
});
addSignedEmail({
  which: "tampered",
  from: ["Ada Lovelace", "ada@example.com"],
  subject: "A note (altered in transit)",
  daysAgo: 0.25,
  mailbox: "inbox",
  unread: true,
});
addSignedEmail({
  which: "imposter",
  from: ["Ada Lovelace", "ada@example.com"],
  subject: "A note (signed by somebody else)",
  daysAgo: 0.3,
  mailbox: "inbox",
  unread: true,
});

// A thread whose unread message is not the last one: someone's server queued
// their reply for hours, so it landed after messages that answer it and sits in
// the middle of the conversation. Opening this thread at the newest message
// left that reply above the fold until the mark-read timer swept it (#87).
{
  const subj = "Compiler timings for the release";
  const t = addEmail({
    from: ["Grace Hopper", "grace@example.org"],
    subject: subj,
    daysAgo: 6,
    mailbox: "inbox",
    html: true,
  });
  const tid = t.threadId as string;
  const reply = (o: {
    from: [string, string];
    daysAgo: number;
    mailbox: string;
    to?: string;
    unread?: boolean;
    html?: boolean;
  }) =>
    addEmail({ ...o, subject: `Re: ${subj}`, threadId: tid, inReplyTo: `${t.id}@mock` });
  reply({
    from: ["Alan Turing", "alan@example.org"],
    daysAgo: 5.5,
    mailbox: "inbox",
    unread: true,
  });
  // Long enough after the unread one that the thread scrolls: opening at the
  // bottom put four messages between the reader and the mail they had not read.
  reply({
    from: ["Demo User", USER],
    to: "grace@example.org",
    daysAgo: 5,
    mailbox: "sent",
    html: true,
  });
  reply({ from: ["Grace Hopper", "grace@example.org"], daysAgo: 4.5, mailbox: "inbox" });
  reply({
    from: ["Margaret Hamilton", "margaret@example.org"],
    daysAgo: 4,
    mailbox: "inbox",
    html: true,
  });
  reply({
    from: ["Demo User", USER],
    to: "margaret@example.org",
    daysAgo: 3.5,
    mailbox: "sent",
  });
  reply({
    from: ["Grace Hopper", "grace@example.org"],
    daysAgo: 3,
    mailbox: "inbox",
    html: true,
  });
}
// Invitation email
{
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//mock//EN\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:inv-1@mock\r\nDTSTAMP:20260820T100000Z\r\nDTSTART:20260825T140000Z\r\nDTEND:20260825T150000Z\r\nSUMMARY:Project kickoff\r\nORGANIZER;CN=Ada Lovelace:mailto:ada@example.org\r\nATTENDEE;CN=Demo User;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:${USER}\r\nLOCATION:Room 4B\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const e = addEmail({
    from: ["Ada Lovelace", "ada@example.org"],
    subject: "Invitation: Project kickoff",
    daysAgo: 0.3,
    mailbox: "inbox",
    unread: true,
  });
  const b = putBlob(ACCOUNT, ics, "text/calendar");
  (e.bodyStructure as Obj).subParts = [
    ...((e.bodyStructure as Obj).subParts as Obj[]),
    {
      partId: "9",
      blobId: b,
      size: ics.length,
      type: "text/calendar",
      name: "invite.ics",
      charset: "utf-8",
      disposition: "attachment",
      cid: null,
    },
  ];
  (e.attachments as Obj[]).push({
    partId: "9",
    blobId: b,
    size: ics.length,
    type: "text/calendar",
    name: "invite.ics",
    charset: "utf-8",
    disposition: "attachment",
    cid: null,
  });
  e.hasAttachment = true;
}

const identities: Obj[] = [
  {
    id: "i1",
    name: "Demo User",
    email: USER,
    replyTo: null,
    bcc: null,
    textSignature: "-- \nDemo User\nGilbert",
    htmlSignature: "<div>-- <br><b>Demo User</b><br>Gilbert</div>",
    mayDelete: false,
  },
  {
    id: "i2",
    name: "Demo (alias)",
    email: "alias@example.com",
    replyTo: null,
    bcc: null,
    textSignature: "",
    htmlSignature: "",
    mayDelete: true,
  },
];
/** One vacation response for the installation; see `pushSubscriptions` above. */
let vacation: Obj = {
  id: "singleton",
  isEnabled: false,
  fromDate: null,
  toDate: null,
  subject: null,
  textBody: null,
  htmlBody: null,
};
const sieveScripts: Obj[] = [];
/** Native Stalwart mail rules and sender lists, per account (`x:MailRule`). */
const mailRulesByAccount = new Map<string, Obj[]>();
const blockedSendersByAccount = new Map<string, Obj[]>();
const safeSendersByAccount = new Map<string, Obj[]>();
const mailRulesFor = (accountId: string): Obj[] => {
  const key = String(accountId);
  let list = mailRulesByAccount.get(key);
  if (!list) {
    list = [];
    mailRulesByAccount.set(key, list);
  }
  return list;
};
const blockedSendersFor = (accountId: string): Obj[] => {
  const key = String(accountId);
  let list = blockedSendersByAccount.get(key);
  if (!list) {
    list = [];
    blockedSendersByAccount.set(key, list);
  }
  return list;
};
const safeSendersFor = (accountId: string): Obj[] => {
  const key = String(accountId);
  let list = safeSendersByAccount.get(key);
  if (!list) {
    list = [];
    safeSendersByAccount.set(key, list);
  }
  return list;
};
let mailRuleSeq = 1;
let senderSeq = 1;

const RULE_HEADER_NAME_RE = /^[A-Za-z0-9._-]+$/;
const RULE_VALUE_CONDITIONS = new Set([
  "From",
  "To",
  "Cc",
  "ToOrCc",
  "RecipientAddress",
  "Subject",
  "Body",
  "SubjectOrBody",
  "AttachmentName",
  "AttachmentType",
  "RecipientDetail",
  "Header",
]);

/** The reasons Stalwart's canonicalisation refuses a mail rule, or null. */
function mailRuleValidationError(rule: Obj): string | null {
  if (!String(rule.name ?? "").trim()) return "The rule name must not be empty.";
  const conditions = (rule.conditions as Obj | undefined) ?? {};
  for (const listName of ["matchAll", "matchAny", "matchNone"]) {
    const list = conditions[listName];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return `The rule ${listName} must be a list.`;
    for (const raw of list as Obj[]) {
      const type = String(raw["@type"] ?? "");
      if (RULE_VALUE_CONDITIONS.has(type)) {
        const values = Object.keys((raw.values as Obj | undefined) ?? {});
        if (!values.length) return "The rule values must not be empty.";
        if (type === "Header") {
          if (!RULE_HEADER_NAME_RE.test(String(raw.header ?? "")))
            return `Invalid header name ${JSON.stringify(String(raw.header ?? ""))}.`;
        }
        if (
          ["From", "To", "Cc", "ToOrCc", "RecipientAddress"].includes(type) &&
          raw.operator === "domain"
        ) {
          for (const value of values)
            if (!/^[^\s@*?\\]+$/.test(value.replace(/^@/, "")))
              return `Invalid domain ${JSON.stringify(value)}.`;
        }
      } else if (type === "HeaderExists") {
        if (!RULE_HEADER_NAME_RE.test(String(raw.header ?? "")))
          return `Invalid header name ${JSON.stringify(String(raw.header ?? ""))}.`;
      } else if (type === "Keyword") {
        if (!Object.keys((raw.keywords as Obj | undefined) ?? {}).length)
          return "The rule keywords must not be empty.";
      } else if (type === "SizeOver" || type === "SizeUnder") {
        const kb = Number(raw.kilobytes);
        if (!Number.isFinite(kb) || kb < 1) return "Invalid rule size.";
      } else if (type === "Schedule") {
        if (!Array.isArray(raw.slots) || !raw.slots.length)
          return "The rule schedule slots must not be empty.";
      }
    }
  }
  const actions = (rule.actions as Obj | undefined) ?? {};
  const added = Object.keys((actions.addKeywords as Obj | undefined) ?? {}).map((k) =>
    k.trim().toLowerCase(),
  );
  const removed = Object.keys((actions.removeKeywords as Obj | undefined) ?? {}).map((k) =>
    k.trim().toLowerCase(),
  );
  if (added.some((k) => !k) || removed.some((k) => !k)) return "Invalid keyword.";
  if (added.some((k) => removed.includes(k)))
    return "A keyword cannot be both added and removed.";
  const redirect = actions.redirect as Obj | undefined;
  if (redirect && !Object.keys((redirect.addresses as Obj | undefined) ?? {}).length)
    return "The rule redirect addresses must not be empty.";
  const moves =
    Object.keys((actions.moveTo as Obj | undefined) ?? {}).length +
    Object.keys((actions.copyTo as Obj | undefined) ?? {}).length;
  const hasOther =
    added.length > 0 ||
    removed.length > 0 ||
    actions.clearKeywords === true ||
    Boolean(actions.setImportance) ||
    Boolean(actions.redirect) ||
    Boolean(actions.reply) ||
    moves > 0 ||
    actions.discard === true;
  const hasAny = hasOther || Boolean(actions.reject) || actions.stopProcessing === true;
  if (!hasAny) return "The rule actions must not be empty.";
  if (actions.reject) {
    if (!String((actions.reject as Obj).reason ?? "").trim())
      return "The rule reject reason must not be empty.";
    if (hasOther) return "A rule that rejects mail cannot have other actions.";
  }
  return null;
}

/**
 * The three methods of one sender-list object (`x:BlockedSender` /
 * `x:SafeSender`): get, create/destroy (entries cannot be edited), query.
 */
function senderListHandlers(
  type: "BlockedSender" | "SafeSender",
  listFor: (accountId: string) => Obj[],
  prefix: string,
) {
  const full = `x:${type}`;
  return {
    [`${full}/get`]: (a: Obj) => {
      const accountId = accountOf(a);
      const list = listFor(accountId);
      const ids = a.ids as string[] | null | undefined;
      const found = ids
        ? (ids.map((id) => list.find((x) => x.id === id)).filter(Boolean) as Obj[])
        : list;
      return {
        accountId: String(a.accountId ?? ACCOUNT),
        state: stateOf(accountId, full),
        list: found,
        notFound: ids ? ids.filter((id) => !list.some((x) => x.id === id)) : [],
      };
    },
    [`${full}/set`]: (a: Obj) => {
      const accountId = accountOf(a);
      const list = listFor(accountId);
      checkIfInState(a, full);
      const created: Obj = {};
      const notCreated: Obj = {};
      const notUpdated: Obj = {};
      const destroyed: string[] = [];
      const notDestroyed: Obj = {};
      for (const id of Object.keys((a.update as Obj) ?? {}))
        notUpdated[id] = {
          type: "forbidden",
          description: "Entries cannot be changed, remove the entry and add a new one.",
        };
      for (const [cid, raw] of Object.entries((a.create as Obj) ?? {})) {
        const address = String((raw as Obj).address ?? "").trim().toLowerCase();
        const invalid =
          !address ||
          (!address.startsWith("@") && !address.includes("@")) ||
          /\s/.test(address);
        if (invalid) {
          notCreated[cid] = {
            type: "invalidProperties",
            properties: ["address"],
            description: `Invalid entry ${JSON.stringify(address)}: use an email address or a domain written as @example.org.`,
          };
          continue;
        }
        const existing = list.find((x) => x.address === address);
        if (existing) {
          notCreated[cid] = {
            type: "alreadyExists",
            existingId: existing.id,
            description: "The entry is already in the list.",
          };
          continue;
        }
        const row = { id: `${prefix}${senderSeq++}`, address };
        list.push(row);
        created[cid] = row;
      }
      for (const id of (a.destroy as string[]) ?? []) {
        const i = list.findIndex((x) => x.id === id);
        if (i < 0) {
          notDestroyed[id] = { type: "notFound" };
          continue;
        }
        list.splice(i, 1);
        destroyed.push(id);
      }
      return setResp(accountId, full, {
        created,
        destroyed,
        ...(Object.keys(notCreated).length ? { notCreated } : {}),
        ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
        ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
      });
    },
    [`${full}/query`]: (a: Obj) => {
      const accountId = accountOf(a);
      const list = [...listFor(accountId)].sort((x, y) =>
        String(x.id).localeCompare(String(y.id)),
      );
      const { position: pos, limit } = queryPaging(a);
      const page = limit ?? 50;
      return {
        accountId: String(a.accountId ?? ACCOUNT),
        queryState: stateOf(accountId, full),
        canCalculateChanges: false,
        position: pos,
        ids: list.slice(pos, pos + page).map((x) => x.id),
        ...(a.calculateTotal ? { total: list.length } : {}),
        limit: page,
      };
    },
  };
}
/**
 * System Sieve scripts (ADR 0006): the `x:SieveSystemScript` registry
 * object, installation-wide rather than per-account — one list, not one per
 * principal, unlike `sieveScripts` above.
 */
const systemSieveScripts: Obj[] = [];
/* A calendar in the shared account, so "Shared with me" and a colleague's
   events appearing in the grid can be exercised. Read-only, as a share is. */
const sharedCalendars: Obj[] = [
  {
    id: "c9",
    name: "Grace — Work",
    description: null,
    color: "#c084fc",
    sortOrder: 0,
    isSubscribed: false,
    isVisible: true,
    isDefault: true,
    includeInAvailability: "all",
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: "UTC",
    shareWith: {},
    myRights: {
      mayReadFreeBusy: true,
      mayReadItems: true,
      mayWriteAll: false,
      mayWriteOwn: false,
      mayUpdatePrivate: false,
      mayRSVP: false,
      mayShare: false,
      mayDelete: false,
    },
  },
];
const sharedEvents: Obj[] = [];
/* A group (team) account the demo user is a member of: its own mailbox, and
   -- unlike a person who shared a folder -- the calendars, address books and
   files the team keeps. Only the mailbox is eager (sidebar counts); the other
   panes discover the rest the way they discover a2's shares.

   Every folder arrives **unsubscribed**, as a real server hands them to a
   member: subscription is per-principal state, and being added to the group
   writes none of it. The client is what subscribes them (`adoptMailboxes` in
   `web/src/store/mail/`), so the mock models the state that write exists for
   -- and the sidebar, which draws a shared tree whole, has a tree that would
   otherwise be Inbox alone. */
const groupMailboxes: Obj[] = [
  mb("g-inbox", "Inbox", "inbox"),
  mb("g-sent", "Sent Items", "sent"),
  mb("g-cases", "Cases", null, "g-inbox"),
].map((m) => ({ ...m, isSubscribed: false }));
const groupEmails: Obj[] = [
  {
    id: "ge1",
    blobId: putBlob(
      GROUP_ACCOUNT,
      "Subject: Welcome to the team mailbox\r\n\r\nHello from the group!",
      "message/rfc822",
    ),
    threadId: "gt1",
    mailboxIds: { "g-inbox": true },
    keywords: { $seen: false },
    size: 128,
    receivedAt: new Date(now()).toISOString(),
    subject: "Welcome to the team mailbox",
    from: [{ name: "Ada Lovelace", email: "ada@example.org" }],
    to: [{ name: "Team", email: "team@example.org" }],
    preview: "Hello from the group!",
    hasAttachment: false,
    textBody: [],
    htmlBody: [],
    attachments: [],
    bodyValues: {},
    messageId: ["ge1@mock"],
  },
];
/* More of the group's mail, through the same builder the demo account's own
   mail uses, so opening a message shows a real body rather than an empty
   pane. Counts are recomputed by recount() below, whichever folders the mail
   lands in. */
addEmail({
  from: ["Grace Hopper", "grace@example.org"],
  subject: "Q3 planning document",
  daysAgo: 0.5,
  mailbox: "g-inbox",
  unread: true,
  html: true,
  into: groupEmails,
  account: GROUP_ACCOUNT,
});
addEmail({
  from: ["Team", "team@example.org"],
  to: "ada@example.org",
  subject: "Re: Q3 planning document",
  daysAgo: 1.2,
  mailbox: "g-sent",
  html: true,
  into: groupEmails,
  account: GROUP_ACCOUNT,
});
/*
 * A group's identities (ADR 0005): one per member of that group's roster, all
 * carrying the group's own address and each carrying that member's own display
 * name and signature — plus the group's own, which the demo starts with and
 * which the agent's mail is signed as.
 *
 * The demo user's is `Demo User`, the name their own identity carries, because
 * that is the binding: a member is offered the group identity carrying their
 * own display name and nothing else, so a group whose identities carry no
 * member's name offers a member nothing at all and cannot be written from.
 * `Team` is nobody's, and shows in the administration as an identity no member
 * of the roster claims.
 *
 * The agent's own is not here: its row in the administration offers to set one,
 * which is the flow that surface is for.
 */
const groupIdentities: Obj[] = [
  {
    id: "gi1",
    name: "Team",
    email: "team@example.org",
    replyTo: null,
    bcc: null,
    textSignature: "",
    htmlSignature: "",
    mayDelete: false,
  },
  {
    id: "gi2",
    name: "Demo User",
    email: "team@example.org",
    replyTo: null,
    bcc: null,
    textSignature: "-- \nDemo User\nGilbert",
    htmlSignature: "<div>-- <br><b>Demo User</b><br>Gilbert</div>",
    mayDelete: true,
  },
];
/* The impersonation target's own identities (ADR 0005). An administrator edits
   a person's list from their own session, so the list has to be one the next
   `Identity/get` sees: a fresh literal per call would answer 200 and change
   nothing, which is the failure the per-account lists above exist to avoid. */
const targetIdentities: Obj[] = [
  {
    id: "bi1",
    name: "Bob",
    email: TARGET_USER,
    replyTo: null,
    bcc: null,
    textSignature: "",
    htmlSignature: "",
    mayDelete: true,
  },
];
/* The second group (design@example.org) the demo user belongs to, so the
   chat panel has two teams to switch between. Leaner than the first: an
   empty folder tree that answers the mailbox probe, one welcome message, an
   identity, and its own Files for chat. */
const group2Mailboxes: Obj[] = [mb("d-inbox", "Inbox", "inbox")];
const group2Emails: Obj[] = [
  {
    id: "de1",
    blobId: putBlob(
      GROUP2_ACCOUNT,
      "Subject: Welcome to the design mailbox\r\n\r\nHello from the design group!",
      "message/rfc822",
    ),
    threadId: "dt1",
    mailboxIds: { "d-inbox": true },
    keywords: { $seen: false },
    size: 128,
    receivedAt: new Date(now()).toISOString(),
    subject: "Welcome to the design mailbox",
    from: [{ name: "Margaret Hamilton", email: "margaret@nasa.example" }],
    to: [{ name: "Design", email: "design@example.org" }],
    preview: "Hello from the design group!",
    hasAttachment: false,
    textBody: [],
    htmlBody: [],
    attachments: [],
    bodyValues: {},
    messageId: ["de1@mock"],
  },
];
const group2Identities: Obj[] = [
  {
    id: "di1",
    name: "Design",
    email: "design@example.org",
    replyTo: null,
    bcc: null,
    textSignature: "",
    htmlSignature: "",
    mayDelete: false,
  },
];
/*
 * The Master's own account.
 *
 * A real account of the directory ships its own mailbox tree and its own
 * identity, so the mock gives it both. What it deliberately does NOT ship is
 * another account's data: its calendars, address books, cards and Files start
 * empty, because the mock seeds nothing the code under test is supposed to
 * create itself -- its `gilbert` folders appear when a write makes them through
 * `FileNode/set`.
 */
const agentMailboxes: Obj[] = [
  mb("inbox", "Inbox", "inbox"),
  mb("drafts", "Drafts", "drafts"),
  mb("sent", "Sent Items", "sent"),
  mb("junk", "Junk Mail", "junk"),
  mb("trash", "Deleted Items", "trash"),
];
const agentEmails: Obj[] = [];
const agentIdentities: Obj[] = [
  {
    id: "ai1",
    name: "Gilbert",
    email: AGENT_ADDRESS,
    replyTo: null,
    bcc: null,
    textSignature: "",
    htmlSignature: "",
    mayDelete: false,
  },
];
/*
 * Mail per account. A group (team) mailbox carries its own folder tree,
 * messages and identity; the account that shared calendars, address books and
 * files carries none -- a person who shared a folder is not a mailbox the
 * reader can open. Whether a real 0.16 server answers Mailbox/get on a
 * folder-share account this way is unverified (mail folder sharing is
 * withdrawn there, and the sharee's session lists the sharer's whole account);
 * the mock says no so the two kinds stay apart, and the client's mailbox
 * probe lists only the accounts that answer with a tree.
 *
 * Two things follow from an account answering no tree, and they are one rule: a
 * read of its mail is empty, and a **create** naming a mailbox it does not have
 * is refused (`invalidProperties`, the way a real server refuses a mailbox that
 * is not there) -- a mock that accepted the write, handed back an id and stored
 * nothing a reader could fetch lied twice about the same call.
 *
 * shortcut: the create is checked; an update that moves a message to a mailbox
 * the account does not have is not, because a move patch names the mailbox in a
 * flat `mailboxIds/<id>` key and nothing here has driven one yet -- check it
 * when a surface moves mail to a computed mailbox.
 *
 * The target principal (ADR 0001) is a fresh account: it has its own Files
 * (see `targetFileNodes`) and nothing else yet. The agent principal has the
 * mailbox and identity an account of the directory has, and nothing else.
 */
const mailboxesFor = (accountId: unknown): Obj[] =>
  accountId === GROUP_ACCOUNT
    ? groupMailboxes
    : accountId === GROUP2_ACCOUNT
      ? group2Mailboxes
      : accountId === AGENT_ACCOUNT
        ? agentMailboxes
        : accountId === SHARED_ACCOUNT || accountId === TARGET_ACCOUNT
          ? []
          : mailboxes;
const emailsFor = (accountId: unknown): Obj[] =>
  accountId === GROUP_ACCOUNT
    ? groupEmails
    : accountId === GROUP2_ACCOUNT
      ? group2Emails
      : accountId === AGENT_ACCOUNT
        ? agentEmails
        : accountId === SHARED_ACCOUNT || accountId === TARGET_ACCOUNT
          ? []
          : emails;
const identitiesFor = (accountId: unknown): Obj[] =>
  accountId === GROUP_ACCOUNT
    ? groupIdentities
    : accountId === GROUP2_ACCOUNT
      ? group2Identities
      : accountId === AGENT_ACCOUNT
        ? agentIdentities
        : accountId === TARGET_ACCOUNT
          ? targetIdentities
          : accountId === SHARED_ACCOUNT
            ? []
            : identities;
const groupCalendars: Obj[] = [
  {
    id: "gc1",
    name: "Team calendar",
    description: null,
    color: "#0d9488",
    sortOrder: 0,
    isSubscribed: false,
    isVisible: true,
    isDefault: true,
    includeInAvailability: "all",
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: "UTC",
    shareWith: {},
    myRights: rightsCal(),
  },
];
const groupEvents: Obj[] = [];
const eventsFor = (accountId: unknown): Obj[] =>
  accountId === SHARED_ACCOUNT
    ? sharedEvents
    : accountId === GROUP_ACCOUNT
      ? groupEvents
      : accountId === GROUP2_ACCOUNT ||
          accountId === TARGET_ACCOUNT ||
          accountId === AGENT_ACCOUNT
        ? []
        : events;
const calendarsFor = (accountId: unknown): Obj[] =>
  accountId === SHARED_ACCOUNT
    ? sharedCalendars
    : accountId === GROUP_ACCOUNT
      ? groupCalendars
      : accountId === GROUP2_ACCOUNT ||
          accountId === TARGET_ACCOUNT ||
          accountId === AGENT_ACCOUNT
        ? []
        : calendars;
const calendars: Obj[] = [
  {
    id: "c1",
    name: "Personal",
    description: null,
    color: "#0f766e",
    sortOrder: 0,
    isSubscribed: true,
    isVisible: true,
    isDefault: true,
    includeInAvailability: "all",
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: "UTC",
    shareWith: null,
    myRights: rightsCal(),
  },
  {
    id: "c2",
    name: "Work",
    description: null,
    color: "#2563eb",
    sortOrder: 1,
    isSubscribed: true,
    isVisible: true,
    isDefault: false,
    includeInAvailability: "all",
    defaultAlertsWithTime: null,
    defaultAlertsWithoutTime: null,
    timeZone: "UTC",
    shareWith: null,
    myRights: rightsCal(),
  },
];
function rightsCal() {
  return {
    mayReadFreeBusy: true,
    mayReadItems: true,
    mayWriteAll: true,
    mayWriteOwn: true,
    mayUpdatePrivate: true,
    mayRSVP: true,
    mayShare: true,
    mayDelete: true,
  };
}
const events: Obj[] = [];
{
  const now = new Date();
  const d = (dayOff: number, h: number) => {
    const x = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + dayOff,
      h,
      0,
      0,
    );
    return x;
  };
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  events.push({
    id: "ev1",
    calendarIds: { c1: true },
    "@type": "Event",
    uid: "ev1",
    title: "Standup",
    start: localDateTime(d(0, 9)),
    timeZone: tz,
    duration: "PT30M",
    recurrenceRule: {
      "@type": "RecurrenceRule",
      frequency: "weekly",
      byDay: [{ day: "mo" }, { day: "tu" }, { day: "we" }, { day: "th" }, { day: "fr" }],
    },
    showWithoutTime: false,
    status: "confirmed",
    freeBusyStatus: "busy",
    privacy: "public",
  });
  events.push({
    id: "ev2",
    calendarIds: { c2: true },
    "@type": "Event",
    uid: "ev2",
    title: "Design review",
    start: localDateTime(d(1, 14)),
    timeZone: tz,
    duration: "PT1H30M",
    showWithoutTime: false,
    locations: { l: { "@type": "Location", name: "Room 2" } },
    participants: {
      me: {
        "@type": "Participant",
        name: "Demo User",
        calendarAddress: `mailto:${USER}`,
        roles: { owner: true, attendee: true },
        participationStatus: "accepted",
      },
      p2: {
        "@type": "Participant",
        name: "Ada Lovelace",
        calendarAddress: "mailto:ada@example.org",
        roles: { attendee: true, required: true },
        participationStatus: "needs-action",
        expectReply: true,
      },
    },
    organizerCalendarAddress: `mailto:${USER}`,
  });
  events.push({
    id: "ev3",
    calendarIds: { c1: true },
    "@type": "Event",
    uid: "ev3",
    title: "Conference",
    start: `${localDateTime(d(3, 0)).slice(0, 10)}T00:00:00`,
    duration: "P2D",
    showWithoutTime: true,
    timeZone: null,
  });
  /*
   * One event in a zone that is not the reader's, because every other fixture
   * here uses the machine's own and so cannot tell a correct conversion from
   * no conversion at all. Dragging this one is what proves a move keeps the
   * time the event says it happens at.
   */
  events.push({
    id: "ev9",
    calendarIds: { c1: true },
    "@type": "Event",
    uid: "ev9",
    title: "Tokyo sync",
    start: localDateTime(d(2, 15)),
    timeZone: "Asia/Tokyo",
    duration: "PT1H",
    showWithoutTime: false,
    color: "#7c3aed",
  });
  events.push({
    id: "ev4",
    calendarIds: { c1: true },
    "@type": "Event",
    uid: "ev4",
    title: "Lunch with Grace",
    start: localDateTime(d(2, 12)),
    timeZone: tz,
    duration: "PT1H",
    showWithoutTime: false,
    color: "#db2777",
  });
  // Two in the shared account, so a colleague's calendar has something in it.
  sharedEvents.push({
    id: "sv1",
    calendarIds: { c9: true },
    "@type": "Event",
    uid: "sv1",
    title: "Grace: release planning",
    start: localDateTime(d(1, 10)),
    timeZone: tz,
    duration: "PT1H",
    showWithoutTime: false,
    status: "confirmed",
    freeBusyStatus: "busy",
    privacy: "public",
  });
  sharedEvents.push({
    id: "sv2",
    calendarIds: { c9: true },
    "@type": "Event",
    uid: "sv2",
    title: "Grace: on leave",
    start: `${localDateTime(d(4, 0)).slice(0, 10)}T00:00:00`,
    duration: "P1D",
    showWithoutTime: true,
    timeZone: null,
  });
  groupEvents.push({
    id: "gv1",
    calendarIds: { gc1: true },
    "@type": "Event",
    uid: "gv1",
    title: "Team sync",
    start: localDateTime(d(2, 11)),
    timeZone: tz,
    duration: "PT45M",
    showWithoutTime: false,
    status: "confirmed",
    freeBusyStatus: "busy",
    privacy: "public",
  });
}
const participantIdentities: Obj[] = [
  {
    id: "pi1",
    name: "Demo User",
    calendarAddress: `mailto:${USER}`,
    sendTo: { imip: `mailto:${USER}` },
    isDefault: true,
  },
];
const abRights = (write = true) => ({
  mayRead: true,
  mayWrite: write,
  mayShare: write,
  mayDelete: write,
});
const addressBooks: Obj[] = [
  {
    id: "ab1",
    name: "Personal",
    description: null,
    sortOrder: 0,
    isDefault: true,
    isSubscribed: true,
    shareWith: {},
    myRights: abRights(),
  },
];
/* A book in the shared account, so "Shared with me" and addressing a message
   from somebody else's contacts can be exercised at all. Read-only, which is
   what a share usually is. The installation's directory is NOT here: it lives in
   the agent account and is served by a route (ADR 0019). */
const sharedAddressBooks: Obj[] = [
  {
    id: "ab9",
    name: "Team contacts",
    description: null,
    sortOrder: 0,
    isDefault: true,
    isSubscribed: false,
    shareWith: {},
    myRights: abRights(false),
  },
];
const sharedCards: Obj[] = [
  {
    id: "sc1",
    addressBookIds: { ab9: true },
    name: { full: "Katherine Johnson" },
    emails: { e1: { address: "katherine@example.org", contexts: {} } },
    phones: {},
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
  {
    id: "sc2",
    addressBookIds: { ab9: true },
    name: { full: "Dorothy Vaughan" },
    emails: { e1: { address: "dorothy@example.org", contexts: {} } },
    phones: {},
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
];
/**
 * One sort property, as Email/query defines them. `hasKeyword` sorts a
 * boolean, and false comes before true -- which is what makes "unread first"
 * an *ascending* sort on $seen.
 */
function compareBy(x: Obj, y: Obj, property: string, keyword?: string): number {
  const addr = (v: unknown) =>
    String(((v as Obj[] | undefined)?.[0] as Obj | undefined)?.email ?? "");
  switch (property) {
    case "receivedAt":
      return String(x.receivedAt).localeCompare(String(y.receivedAt));
    case "sentAt":
      return String(x.sentAt ?? x.receivedAt).localeCompare(
        String(y.sentAt ?? y.receivedAt),
      );
    case "size":
      return Number(x.size ?? 0) - Number(y.size ?? 0);
    case "subject":
      return String(x.subject ?? "").localeCompare(String(y.subject ?? ""));
    case "from":
      return addr(x.from).localeCompare(addr(y.from));
    case "to":
      return addr(x.to).localeCompare(addr(y.to));
    case "hasKeyword": {
      const has = (e: Obj) =>
        keyword && (e.keywords as Obj | undefined)?.[keyword] ? 1 : 0;
      return has(x) - has(y);
    }
    default:
      return 0;
  }
}

/** A server that does not implement sorting on keywords, so the fallback can be developed against. */
const NO_KEYWORD_SORT = process.env.MOCK_NO_KEYWORD_SORT === "1";

/** The floor Stalwart puts under a requested EventSource ping interval. */
const PING_FLOOR_SECONDS = 30;

/*
 * An account that may not send calendar invitations.
 *
 * 0.16.21 rejects a `CalendarEvent/set` that asks for scheduling messages when
 * the account lacks the `calendarSchedulingSend` permission, rather than
 * accepting the write and quietly sending nothing. **Confirmed live on 0.16.21
 * (2026-09-06)** against an account holding a role with that permission
 * disabled: `sendSchedulingMessages: true` came back `notCreated` with
 * `forbidden` and the text below, while the identical request with the flag
 * false was created normally. Set MOCK_NO_SCHEDULING_SEND=1 to develop against
 * that account.
 */
const NO_SCHEDULING_SEND = process.env.MOCK_NO_SCHEDULING_SEND === "1";
const SCHEDULING_FORBIDDEN =
  "This account is not allowed to send calendar scheduling messages.";

const groupAddressBooks: Obj[] = [
  {
    id: "gab1",
    name: "Team directory",
    description: null,
    sortOrder: 0,
    isDefault: true,
    isSubscribed: false,
    shareWith: {},
    myRights: abRights(true),
  },
];
const groupCards: Obj[] = [
  {
    id: "gs1",
    addressBookIds: { gab1: true },
    name: { full: "Marie Curie" },
    emails: { e1: { address: "marie@example.org", contexts: {} } },
    phones: {},
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
  {
    id: "gs2",
    addressBookIds: { gab1: true },
    name: { full: "Niels Bohr" },
    emails: { e1: { address: "niels@example.org", contexts: {} } },
    phones: {},
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
];
/*
 * The Master's own books and cards (ADR 0019): the administrator's route writes
 * the Global contacts directory into this account, as the installation's agent,
 * and the read route serves it to every session from the same account. The
 * directory is therefore a book here, named by the shared constant, so the mock
 * cannot drift from the client about which book is the directory.
 *
 * Module state, like every other fixture in this file: the mock is one
 * process, and the test runner gives each test file its own, so a book a test
 * creates is not inherited by another file.
 */
const masterAddressBooks: Obj[] = [
  {
    id: "gc1",
    name: GLOBAL_CONTACTS_BOOK_NAME,
    description: null,
    sortOrder: 0,
    isDefault: false,
    isSubscribed: true,
    shareWith: {},
    myRights: abRights(),
  },
];
/* Two people the installation's directory carries, in the agent's own book.
   Deliberately nobody the account also keeps in its own book (`cards` above):
   a name in both would read as a duplicate row in "All contacts". */
const masterCards: Obj[] = [
  {
    id: "gc1c1",
    addressBookIds: { gc1: true },
    name: { full: "Katherine Johnson" },
    emails: { e1: { address: "katherine@example.org", contexts: {} } },
    phones: { p1: { number: "+44 20 7946 0001" } },
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
  {
    id: "gc1c2",
    addressBookIds: { gc1: true },
    name: { full: "Barbara Liskov" },
    emails: { e1: { address: "barbara@example.org", contexts: {} } },
    phones: { p1: { number: "+44 20 7946 0002" } },
    organizations: {},
    nicknames: {},
    addresses: {},
    notes: {},
    updated: new Date(now()).toISOString(),
  },
];

const booksFor = (accountId: unknown): Obj[] =>
  accountId === SHARED_ACCOUNT
    ? sharedAddressBooks
    : accountId === GROUP_ACCOUNT
      ? groupAddressBooks
      : accountId === AGENT_ACCOUNT
        ? masterAddressBooks
        : accountId === GROUP2_ACCOUNT || accountId === TARGET_ACCOUNT
          ? []
          : addressBooks;

/**
 * The cards a ContactCard call reaches, by account: the one rule, once.
 *
 * `TARGET_ACCOUNT` is named empty here for the reason every sibling accessor
 * names it empty: an impersonated session's primary account is the target, and
 * the target holds no address book in this mock. Without that branch it fell
 * through to `cards`, so impersonating bob@example.com served the demo user's
 * own six contacts to him — and a `ContactCard/set` with a destroy inside it
 * removed a contact the demo user's own session then could not see. Every other
 * accessor in this file already said so; this one did not.
 */
const cardsFor = (accountId: unknown): Obj[] =>
  accountId === SHARED_ACCOUNT
    ? sharedCards
    : accountId === GROUP_ACCOUNT
      ? groupCards
      : accountId === AGENT_ACCOUNT
        ? masterCards
        : accountId === GROUP2_ACCOUNT || accountId === TARGET_ACCOUNT
          ? []
          : cards;
/** One per contact, by index; a gap means that card has no birthday. */
const BIRTHDAYS: Array<{ year?: number; month: number; day: number } | null> = [
  { year: 1815, month: 12, day: 10 },
  { month: 6, day: 9 }, // no year: the common case
  { year: 1912, month: 6, day: 23 },
  null,
  { year: 2000, month: 2, day: 29 }, // lands on the 28th in a non-leap year
  { year: 1918, month: 8, day: 26 },
];

const cards: Obj[] = people.slice(0, 6).map((p, i) => {
  const [given, surname] = p[0]!.split(" ");
  return {
    id: `cc${i}`,
    addressBookIds: { ab1: true },
    "@type": "Card",
    version: "1.0",
    uid: `uid-cc${i}`,
    kind: "individual",
    name: {
      components: [
        { kind: "given", value: given },
        { kind: "surname", value: surname ?? "" },
      ],
      isOrdered: true,
    },
    emails: { e1: { address: p[1], contexts: { work: true } } },
    phones:
      i % 2
        ? { p1: { number: `+1 555 010${i}`, features: { mobile: true } } }
        : undefined,
    organizations: i % 3 ? { o1: { name: "Example Corp" } } : undefined,
    /*
     * Birthdays on most but not all of them, and one with no year, because a
     * card that records only a day and month is the common case rather than
     * the exceptional one.
     */
    anniversaries: BIRTHDAYS[i]
      ? {
          a1: {
            "@type": "Anniversary",
            kind: "birth",
            date: { "@type": "PartialDate", ...BIRTHDAYS[i] },
          },
        }
      : undefined,
  };
});
/**
 * The directory: every principal this server knows, which is what
 * `Principal/query` and `Principal/get` answer from. Exported so a test can
 * enlarge it: a directory larger than one page is the only way to exercise the
 * paging a reader of a real installation needs, and the mock's own handful of
 * principals fit in a single page.
 */
export const principals: Obj[] = people.slice(0, 5).map((p, i) => ({
  id: `pr${i}`,
  type: "individual",
  name: p[0],
  description: null,
  email: p[1],
  timeZone: "UTC",
}));
// A principal the directory lists and the mock will not seal a session onto,
// so the publish's "one account refused, the rest written" branch is reachable
// here (see `REFUSED_USER`). It sits before the agent principal in the
// directory on purpose: a fan-out that stopped at the refusal would leave the
// accounts after it -- the agent's own among them -- without the policy.
// Present only when the environment names it.
if (REFUSED_USER)
  principals.push({
    id: "pr-refused",
    type: "individual",
    name: "Refused Account",
    description: null,
    email: REFUSED_USER,
    timeZone: "UTC",
  });
// Group principals, so the directory and the sharing pickers can offer
// teams. The demo user is a member of `team@example.org` (its account is in
// the demo session below); `design@example.org` is the agent's own group, which
// the demo is not a member of and still administers through the agent's grant;
// `legal@example.org` is a group neither holds, for the surfaces that must
// refuse (ADR 0004).
principals.push(
  {
    id: "pr-team",
    type: "group",
    name: "Team",
    description: null,
    email: "team@example.org",
    timeZone: "UTC",
  },
  {
    id: "pr-legal",
    type: "group",
    name: "Legal",
    description: null,
    email: "legal@example.org",
    timeZone: "UTC",
  },
);
// The agent principal, a directory account like any other: it can be found in
// the directory, mentioned in a group chat and impersonated by an admin who
// manages it.
principals.push({
  id: "pr-agent",
  type: "individual",
  name: "Gilbert",
  description: null,
  email: AGENT_ADDRESS,
  timeZone: "UTC",
});
const fileNodes: Obj[] = [
  {
    id: "f1",
    parentId: null,
    nodeType: "directory",
    blobId: null,
    size: null,
    name: "Documents",
    type: null,
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
    role: "documents",
  },
  {
    id: "f2",
    parentId: "f1",
    nodeType: "file",
    blobId: putBlob(ACCOUNT, "hello world", "text/plain"),
    size: 11,
    name: "notes.txt",
    type: "text/plain",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
  {
    id: "f3",
    parentId: null,
    nodeType: "file",
    blobId: putBlob(ACCOUNT, "%PDF-1.4 mock", "application/pdf"),
    size: 14,
    name: "report.pdf",
    type: "application/pdf",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
];

/* What the shared account holds. Its own nodes, so opening the share in Files
   shows something different from the reader's own folders rather than the same
   list under another name. */
const sharedFileNodes: Obj[] = [
  {
    id: "s1",
    parentId: null,
    nodeType: "directory",
    blobId: null,
    size: null,
    name: "Team plans",
    type: null,
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
  {
    id: "s2",
    parentId: "s1",
    nodeType: "file",
    blobId: putBlob(SHARED_ACCOUNT, "shared notes", "text/plain"),
    size: 12,
    name: "roadmap.txt",
    type: "text/plain",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
];
/** The group's own `gilbert` app folder, named once for the fixture and the seed. */
const GROUP_APP_FOLDER = "gf3";
/** The second group's own app folder, for the workorder it wholly owns. */
const GROUP2_APP_FOLDER = "gf5";
/** The node list an account owns. */
const groupFileNodes: Obj[] = [
  {
    id: "gf1",
    parentId: null,
    nodeType: "directory",
    blobId: null,
    size: null,
    name: "Team files",
    type: null,
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
  {
    id: "gf2",
    parentId: "gf1",
    nodeType: "file",
    blobId: putBlob(GROUP_ACCOUNT, "Team agenda\n", "text/plain"),
    size: 11,
    name: "agenda.txt",
    type: "text/plain",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
  /*
   * The group's own app folder, with one assignment in it (ADR 0005): the demo
   * user sends as `gi2`, the identity carrying their own display name, so the
   * demo's group mailbox offers their own sender rather than the group's. The
   * document is data like any other, and it is what the administration writes —
   * a member absent from it sends as the group's own identity, which is the
   * state every other member of this fixture is in.
   */
  {
    id: GROUP_APP_FOLDER,
    parentId: null,
    nodeType: "directory",
    blobId: null,
    size: null,
    name: "gilbert",
    type: null,
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
  {
    id: "gf4",
    parentId: GROUP_APP_FOLDER,
    nodeType: "file",
    blobId: putBlob(
      GROUP_ACCOUNT,
      JSON.stringify({ v: 1, members: { [USER]: "gi2" } }),
      "application/json",
    ),
    size: null,
    name: "identity-assignments.json",
    type: "application/json",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  },
];
const nodesFor = (accountId: unknown): Obj[] =>
  accountId === SHARED_ACCOUNT
    ? sharedFileNodes
    : accountId === GROUP_ACCOUNT
      ? groupFileNodes
      : accountId === GROUP2_ACCOUNT
        ? group2FileNodes
        : accountId === TARGET_ACCOUNT
          ? targetFileNodes
          : accountId === AGENT_ACCOUNT
            ? agentFileNodes
            : fileNodes;

/** The second group's Files: chat provisions its `gilbert` folder on demand. */
const group2FileNodes: Obj[] = [];

/** The node list the target principal (ADR 0001) owns: an empty account. */
const targetFileNodes: Obj[] = [];

/**
 * The Master's own Files: where the installation's documents live. The demo
 * seed below puts the company KB and the workorder registry in its `gilbert`
 * folder, so the mock shows the product's own features rather than only what a
 * test creates.
 */
const agentFileNodes: Obj[] = [];

/*
 * The demo's company knowledge base and workorders (see `knowledgeSeed.ts`),
 * seeded into the Master's account and, for the group-assigned section, the
 * group's own. Everything is derived from the shared builders, so a field or a
 * branching rule the model gains appears in the demo without a second
 * definition.
 */
const demoSeed = demoSeedNodes({
  putBlob,
  at: new Date(now()).toISOString(),
  master: AGENT_ACCOUNT,
  author: AGENT_ADDRESS,
  signedBy: USER,
  group: GROUP_ACCOUNT,
  groupAppFolder: GROUP_APP_FOLDER,
  group2: GROUP2_ACCOUNT,
  group2AppFolder: GROUP2_APP_FOLDER,
});
agentFileNodes.push(...demoSeed.master);
groupFileNodes.push(...demoSeed.group);
group2FileNodes.push(...demoSeed.group2);

/*
 * The demo's outbound lists (see `outboundSeed.ts`): three campaigns being worked
 * and the one that has been closed, each a list with the script its callers read,
 * and the cards the calls have already created for the people they reached.
 */
const demoOutbound = demoOutboundNodes({
  putBlob,
  at: new Date(now()).toISOString(),
  group: GROUP_ACCOUNT,
  groupAppFolder: GROUP_APP_FOLDER,
  book: "gab1",
  author: USER,
});
groupFileNodes.push(...demoOutbound.nodes);
groupCards.push(...demoOutbound.cards);
function fr() {
  return {
    mayRead: true,
    mayAddChildren: true,
    mayRename: true,
    mayDelete: true,
    mayModifyContent: true,
    mayShare: true,
  };
}

function recountMail(ms: Obj[], es: Obj[]) {
  for (const m of ms) {
    const inBox = es.filter((e) => (e.mailboxIds as Obj)[m.id as string]);
    m.totalEmails = inBox.length;
    m.unreadEmails = inBox.filter((e) => !(e.keywords as Obj | undefined)?.$seen).length;
    const threads = new Set(inBox.map((e) => e.threadId));
    m.totalThreads = threads.size;
    m.unreadThreads = new Set(
      inBox.filter((e) => !(e.keywords as Obj).$seen).map((e) => e.threadId),
    ).size;
  }
}
/* Counts follow the mail, for whichever account holds it. */
function recount() {
  recountMail(mailboxes, emails);
  recountMail(groupMailboxes, groupEmails);
  recountMail(group2Mailboxes, group2Emails);
  recountMail(agentMailboxes, agentEmails);
}
recount();

/* ---------- helpers ---------- */
function pick(o: Obj, props?: string[] | null): Obj {
  if (!props) return o;
  const out: Obj = { id: o.id };
  for (const p of props)
    if (p in o) out[p] = o[p];
    else if (p.startsWith("header:")) out[p] = null;
  return out;
}
function resolveRefs(
  args: Obj,
  responses: [string, Obj, string][],
  creations: Record<string, string>,
): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(args)) {
    if (k.startsWith("#")) {
      const r = v as { resultOf: string; name: string; path: string };
      const resp = responses.find((x) => x[2] === r.resultOf && x[0] === r.name);
      out[k.slice(1)] = resp ? jsonPointer(resp[1], r.path) : [];
    } else out[k] = resolveCreationIds(v, creations, k);
  }
  return out;
}

/**
 * Creation references (RFC 8620 5.3): a `#creationId` anywhere a real id would
 * go, pointing at something created earlier in the same request. Sending a
 * message uses one -- `EmailSubmission/set` names the email as `#m` -- so
 * without this the mock quietly declines to create any submission at all.
 *
 * `onSuccessUpdateEmail` is left alone: its keys are creation ids by design and
 * the method that receives them resolves them itself.
 */
function resolveCreationIds(
  value: unknown,
  creations: Record<string, string>,
  key?: string,
): unknown {
  if (key === "onSuccessUpdateEmail") return value;
  if (typeof value === "string") {
    return value.startsWith("#") && creations[value.slice(1)]
      ? creations[value.slice(1)]!
      : value;
  }
  if (Array.isArray(value)) return value.map((v) => resolveCreationIds(v, creations));
  if (value && typeof value === "object") {
    const out: Obj = {};
    for (const [k, v] of Object.entries(value as Obj)) {
      const nk = k.startsWith("#") && creations[k.slice(1)] ? creations[k.slice(1)]! : k;
      out[nk] = resolveCreationIds(v, creations, k);
    }
    return out;
  }
  return value;
}
function jsonPointer(obj: unknown, path: string): unknown {
  const parts = path.split("/").filter(Boolean);
  let cur: unknown = obj;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p === "*") {
      const rest = parts.slice(i + 1).join("/");
      const arr = (cur as unknown[]).flatMap((x) => {
        const v = jsonPointer(x, `/${rest}`);
        return Array.isArray(v) ? v : [v];
      });
      return arr;
    }
    cur = (cur as Obj)?.[p];
  }
  return cur;
}
function matchFilter(e: Obj, f: Obj | undefined): boolean {
  if (!f) return true;
  if (f.operator) {
    const conds = (f.conditions as Obj[]).map((c) => matchFilter(e, c));
    return f.operator === "AND"
      ? conds.every(Boolean)
      : f.operator === "OR"
        ? conds.some(Boolean)
        : !conds.some(Boolean);
  }
  const kw = e.keywords as Obj;
  if (f.inMailbox && !(e.mailboxIds as Obj)[f.inMailbox as string]) return false;
  if (f.hasKeyword && !kw[f.hasKeyword as string]) return false;
  if (f.notKeyword && kw[f.notKeyword as string]) return false;
  if (f.hasAttachment !== undefined && Boolean(e.hasAttachment) !== f.hasAttachment)
    return false;
  const hay =
    `${e.subject} ${JSON.stringify(e.from)} ${JSON.stringify(e.to)} ${e.preview}`.toLowerCase();
  for (const k of ["text", "subject", "from", "to", "body"])
    if (f[k] && !hay.includes(String(f[k]).toLowerCase())) return false;
  if (f.before && String(e.receivedAt) >= String(f.before)) return false;
  if (f.after && String(e.receivedAt) < String(f.after)) return false;
  if (f.minSize && Number(e.size) < Number(f.minSize)) return false;
  if (f.maxSize && Number(e.size) > Number(f.maxSize)) return false;
  return true;
}

/**
 * The paging a `/query` was asked for.
 *
 * `position` and `limit` are `UnsignedInt` in RFC 8620 §5.5, so a negative one
 * is refused `invalidArguments` rather than slicing from the end the way
 * `Array.slice` would — one caller's typo silently answered a different page.
 * A real 0.16 server refuses it; `Email/query` and `FileNode/query` do here.
 * `limit` absent or `null` means the server's own page, and each caller picks
 * its own default for that.
 */
function queryPaging(a: Obj): { position: number; limit: number | null } {
  const position = a.position;
  if (
    position !== undefined &&
    position !== null &&
    (typeof position !== "number" || !Number.isInteger(position) || position < 0)
  )
    throw new MethodError("invalidArguments", "position must be a non-negative integer");
  const limit = a.limit;
  if (
    limit !== undefined &&
    limit !== null &&
    (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0)
  )
    throw new MethodError("invalidArguments", "limit must be a non-negative integer");
  return {
    position: typeof position === "number" ? position : 0,
    limit: typeof limit === "number" ? limit : null,
  };
}
/**
 * Apply one JMAP patch (RFC 8620 §5.3): each key is a `/`-separated JSON
 * Pointer, and every segment is walked -- so `participants/me/participationStatus`
 * lands inside `participants.me`, the shape a real server stores, rather than
 * becoming the single literal key `"me/participationStatus"` that no server
 * produces.
 *
 * An intermediate object the path names but the object lacks is created rather
 * than refused `invalidPatch`, and a `null` value removes the property at the
 * path (the RFC's "remove the property"). Nothing in Gilbert sends a patch
 * whose parent is absent, so the created intermediate is a case the mock is
 * forgiving about, not one a client can rely on.
 */
function applyPatch(obj: Obj, patch: Obj) {
  for (const [path, v] of Object.entries(patch)) {
    const parts = path.split("/");
    let cur: Obj = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i]!;
      const next = cur[segment];
      if (next == null || typeof next !== "object") cur[segment] = {};
      cur = cur[segment] as Obj;
    }
    const last = parts[parts.length - 1]!;
    if (v === null) delete cur[last];
    else cur[last] = v;
  }
}

/* ---------- method handlers ---------- */
type Handler = (args: Obj, who: Identity) => Obj | [string, Obj][];
/** A method-level failure, surfaced as ["error", {type, description}, id]. */
class MethodError extends Error {
  constructor(
    public readonly type: string,
    description?: string,
  ) {
    super(description ?? type);
  }
}

/**
 * The forms Stalwart 1.0 admits for a header property, and the refusal for any
 * other (`is_allowed_form`, `crates/jmap-proto/src/object/email.rs`, v1.0.0).
 *
 * A header not named here admits every form; `asRaw` is admitted everywhere and
 * a property with no form at all is raw. `Return-Path` and `Received` admit raw
 * alone, and the `List-*` family admits `asURLs` — so a request carrying
 * `:asText` on any of them fails the whole `Email/get`, which is the bug this
 * table exists to reproduce.
 */
const HEADER_FORMS: Readonly<Record<string, readonly string[]>> = {
  subject: ["asText"],
  comments: ["asText"],
  keywords: ["asText"],
  from: ["asAddresses"],
  sender: ["asAddresses"],
  "reply-to": ["asAddresses"],
  to: ["asAddresses"],
  cc: ["asAddresses"],
  bcc: ["asAddresses"],
  "resent-from": ["asAddresses"],
  "resent-sender": ["asAddresses"],
  "resent-to": ["asAddresses"],
  "resent-cc": ["asAddresses"],
  "resent-bcc": ["asAddresses"],
  "message-id": ["asMessageIds"],
  "in-reply-to": ["asMessageIds"],
  references: ["asMessageIds"],
  "resent-message-id": ["asMessageIds"],
  date: ["asDate"],
  "resent-date": ["asDate"],
  "list-help": ["asURLs"],
  "list-unsubscribe": ["asURLs"],
  "list-subscribe": ["asURLs"],
  "list-post": ["asURLs"],
  "list-owner": ["asURLs"],
  "list-archive": ["asURLs"],
  "return-path": [],
  received: [],
};

/** Whether a requested property is a header asked for in a form it does not admit. */
function formRefused(property: string): boolean {
  if (!property.startsWith("header:")) return false;
  const [name = "", form] = property.slice("header:".length).split(":");
  if (!form || form === "asRaw") return false;
  const allowed = HEADER_FORMS[name.toLowerCase()];
  return allowed ? !allowed.includes(form) : false;
}

const MAX_OBJECTS = 500;

/**
 * Stalwart refuses a whole method call that carries more objects than it will
 * process at once - it does not quietly handle the first 500. Enforce the same
 * ceiling the session advertises, so an unbatched client fails here too.
 */
function enforceLimits(name: string, args: Obj): void {
  const tooLarge = () => {
    throw new MethodError(
      "requestTooLarge",
      "The number of ids requested by the client exceeds the maximum number the server is willing to process in a single method call.",
    );
  };
  if (name.endsWith("/get")) {
    const ids = args.ids as unknown[] | null | undefined;
    if (Array.isArray(ids) && ids.length > MAX_OBJECTS) tooLarge();
  }
  if (name.endsWith("/set")) {
    const n =
      Object.keys((args.create as Obj) ?? {}).length +
      Object.keys((args.update as Obj) ?? {}).length +
      ((args.destroy as unknown[] | undefined)?.length ?? 0);
    if (n > MAX_OBJECTS) tooLarge();
  }
}

/**
 * The compare-and-set a test can make this server lose, for one principal.
 *
 * A conditional write is refused when the account moved between the read and
 * the write, and a test cannot arrange that race from the outside: both happen
 * inside one publish, with no request boundary between them to interrupt. So a
 * test names the principal whose conditional writes are to lose
 * (`casLoses.forAddress`) and how many of them lose (`casLoses.count`, counted
 * down as they do), and this server answers exactly as a real folder that
 * moved answers: the state advances, the whole `FileNode/set` is refused with
 * `stateMismatch`, and nothing the request asked for is applied. The account
 * really does move, so the refusal is not a lie about it — whatever document
 * was there before the attempt is still there after it, which is what a caller
 * that lost its race has to be able to count on.
 *
 * Empty and zero, the defaults, refuse nothing: every other run of the mock
 * behaves as it does everywhere else. The refusal lands on the principal whose
 * address the test named, and moves the state of the account the request's own
 * conditional write is against (`accountOf` above) — the account a real folder
 * that moved would have moved.
 *
 * A **create** carries no `ifInState`, so it never loses here: what a test
 * arranges to lose is the first conditional write of the act it is asking about,
 * which for a replacement is the marking that closes the predecessor.
 */
export const casLoses = {
  /** The address whose conditional writes lose; empty for none. */
  forAddress: "",
  /** How many of them lose, counted down as they do. */
  count: 0,
};

/**
 * How many blobs this server has been asked to store since it started.
 *
 * Stalwart charges an account for every upload and never reclaims one, so a
 * write that changes nothing is a write that spends quota for no reason --
 * that is what `writeFile` in `server/src/appFolder.ts` exists to avoid, and
 * this is the only way a test can see it happen: the upload route is the one
 * place a blob is bought, and everything a client is shown is unaffected by
 * counting them. Between tests it keeps counting (the process is the fixture),
 * so a test reads it before and after the write it is asking about rather than
 * expecting a zero.
 */
export const uploads = { count: 0 };

/**
 * How many JMAP method calls this server has served, by name.
 *
 * A surface's cost is the number of calls it makes, and a call the client
 * never sees (a probe behind a route, a session read) is invisible from the
 * outside: this is the only way a test can see that a read paid for the same
 * answer twice. A route that resolves one thing per request moves one counter;
 * one that resolves it once per group moves it once per group, and with more
 * than a couple of groups that is a quadratic walk, which is the difference
 * this exists to catch. `resetCalls()` clears it; the mock nothing else reads
 * it.
 */
export const methodCalls: Record<string, number> = {};
export function resetCalls(): void {
  for (const name of Object.keys(methodCalls)) delete methodCalls[name];
}

/**
 * The compare-and-set every `/set` on the mock honours: `ifInState` names the
 * state the client read, and a set whose type has moved on since is refused --
 * the whole method call, with the error object RFC 8620 §5.3 defines for it,
 * which is the shape a JMAP client sees (`web/src/...` raises its typed error
 * from exactly this). Nothing the request asked for is applied: the check runs
 * before any object is touched, the way a real server fails the call rather
 * than the objects in it.
 *
 * Not checked against a live server: the error *type* is the RFC's, not a
 * string quoted from 0.16. The behaviour it stands for is one the product
 * relies on -- documents plus conditional writes, no lock anywhere -- so a
 * mock that ignored `ifInState` would leave every conditional write untested.
 *
 * Asked of a real Stalwart 0.16 instance on 2026-09-11 (on credentials the
 * owner supplies, by `scripts/probe-conditional-writes.mjs`), and this
 * simulation matches every answer: `FileNode/set` honours `ifInState`; a
 * mismatch arrives as `stateMismatch`, never as `invalidArguments`; the FileNode
 * state token advances on every write that matters, so a token read before one
 * is refused after it; and a blob **upload** — which writes no node — does not
 * advance it. That last answer is what makes the order `writeAppFileAt` uses
 * (read the state, upload, set conditionally) safe, and the probe asks that
 * composed order as its own question.
 */
function checkIfInState(a: Obj, type: string): void {
  const asked = a.ifInState;
  if (asked === undefined || asked === null) return;
  if (String(asked) !== stateOf(accountOf(a), type))
    throw new MethodError(
      "stateMismatch",
      `The ${type} objects have changed since the state given in ifInState.`,
    );
}

/**
 * The response of a `/set`, stamped with the state of the type it wrote: the
 * state a client read (`oldState`) and the state it left behind (`newState`),
 * which is the token its next conditional write must carry.
 *
 * The state moves **only when the call really created, updated or destroyed
 * something**: a `/set` that changed nothing (nothing asked for, everything
 * refused) leaves it where it was, the way a real server does. Bumping on
 * every call made a refused write invalidate a token read before it and hand a
 * client a spurious `stateMismatch` for a token the server never invalidated.
 */
const setResp = (accountId: string, type: string, extra: Obj = {}): Obj => {
  const oldState = stateOf(accountId, type);
  const changed =
    Object.keys((extra.created as Obj) ?? {}).length > 0 ||
    Object.keys((extra.updated as Obj) ?? {}).length > 0 ||
    ((extra.destroyed as unknown[] | undefined)?.length ?? 0) > 0;
  if (changed) bumpState(accountId, type);
  return {
    accountId,
    oldState,
    newState: stateOf(accountId, type),
    created: {},
    updated: {},
    destroyed: [],
    ...extra,
  };
};

/*
 * `Mailbox/get` does not return `shareWith` unless a client asks for it by
 * name: a `/get` with no `properties` comes back without the field at all.
 * Confirmed on 0.16.19 (2026-08-27) against a mailbox that really was shared.
 * The mock handing it over unasked meant a client that never asked still saw
 * every share, and the one place that did not -- the real server -- showed
 * nothing shared at all.
 *
 * Calendars and address books are not the same: 0.16.21 returns every property
 * from `Calendar/get` and `AddressBook/get` when `properties` is omitted or
 * null, `shareWith` included. **Confirmed live
 * on 0.16.21 (2026-09-06):** both come back with the full set, while
 * `Mailbox/get` on the same server still omits it — so this stays, and it
 * stays applied to mailboxes alone.
 */
function hideShareWithUnlessAsked(a: Obj, res: { list: Obj[] }): { list: Obj[] } {
  if (a.properties) return res;
  return { ...res, list: res.list.map(({ shareWith: _drop, ...rest }) => rest) };
}

/**
 * A stored FileNode as Stalwart 1.0's wire names it: `@type` with capitalised
 * values and `mediaType` for the MIME. The store keeps the tree's own words, so
 * this pair is where the mock speaks the protocol and nowhere else.
 */
function wireFileNode(node: Obj): Obj {
  const out: Obj = { ...node };
  if ("nodeType" in out) {
    out["@type"] = fileNodeWireKind(out.nodeType);
    delete out.nodeType;
  }
  if ("type" in out) {
    out.mediaType = out.type;
    delete out.type;
  }
  return out;
}

/** A wire FileNode as this store keeps it: `nodeType` lower case, `type` MIME. */
function localFileNode(node: Obj): Obj {
  const out: Obj = { ...node };
  if ("@type" in out) {
    out.nodeType = fileNodeLocalKind(out["@type"]);
    delete out["@type"];
  }
  if ("mediaType" in out) {
    out.type = out.mediaType;
    delete out.mediaType;
  }
  return out;
}

/** A create or an update that names a node the way 0.16 did is refused, as 1.0 does. */
function refuseLocalNodeNames(node: Obj): void {
  const named = ["nodeType", "type"].filter((key) => key in node);
  if (named.length) throw new SetError("invalidProperties", "Invalid property.", named);
}

function genericGet(list: Obj[], type: string) {
  return (a: Obj) => {
    const ids = a.ids as string[] | null | undefined;
    const found = ids
      ? (ids.map((id) => list.find((x) => x.id === id)).filter(Boolean) as Obj[])
      : list;
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountOf(a), type),
      list: found.map((x) => pick(x, a.properties as string[] | null)),
      notFound: ids ? ids.filter((id) => !list.some((x) => x.id === id)) : [],
    };
  };
}
/**
 * An id, as either a stored event or one occurrence of one.
 *
 * A synthetic id whose base is gone, or whose date the rule no longer
 * generates (excluded, or past a `count`), resolves to nothing — `notFound`,
 * the way the server answers for an occurrence that is not there any more.
 */
function resolveEvent(list: Obj[], id: string): { base: Obj; occ?: Occurrence } | null {
  const direct = list.find((x) => x.id === id);
  if (direct) return { base: direct };
  const parsed = parseSyntheticId(id);
  if (!parsed) return null;
  const base = list.find((x) => x.id === parsed.baseId);
  if (!base) return null;
  const occ = occurrenceAt(base, parsed.recurrenceId);
  return occ ? { base, occ } : null;
}

/**
 * Every node under one, so a cascade destroy can take a branch with its trunk.
 *
 * The client has the same walk for the same shape of tree (`descendantIds` in
 * `web/src/lib/folderMove.ts`), and it is written out again here rather than
 * shared because the two live on opposite sides of the wire: the server's copy
 * is over its own node array and the client's is over a record of mailboxes and
 * file nodes. The depth guard is the same one and for the same reason.
 */
function descendantIdsIn(list: Obj[], id: string): string[] {
  const out: string[] = [];
  let frontier: string[] = [id];
  for (let depth = 0; depth < 50 && frontier.length; depth++) {
    const next: string[] = [];
    for (const n of list) {
      const held = String(n.id);
      if (n.parentId && frontier.includes(String(n.parentId)) && !out.includes(held)) {
        out.push(held);
        next.push(held);
      }
    }
    frontier = next;
  }
  return out;
}

/** Thrown from an onCreate hook to refuse a create the way a real server would. */
class SetError extends Error {
  constructor(
    readonly type: string,
    readonly description: string,
    readonly properties?: string[],
    /** The node already carrying the name, for `alreadyExists`. */
    readonly existingId?: string,
  ) {
    super(description);
  }
  toJSON(): Obj {
    return {
      type: this.type,
      description: this.description,
      ...(this.properties ? { properties: this.properties } : {}),
      ...(this.existingId ? { existingId: this.existingId } : {}),
    };
  }
}

/**
 * What this mock can say about a Sieve script without a Sieve parser.
 *
 * The checks are structural — it is not empty, its braces balance — which is
 * what a caller gets from a real server's own compile step's first refusal, and
 * enough that the client's validate-before-save path is not permanently green.
 * The message a real 0.16 gives is longer; no surface reads past it.
 */
function badSieveContents(contents: unknown): string | null {
  if (typeof contents !== "string" || !contents.trim()) return "Sieve script is empty.";
  const opens = (contents.match(/\{/g) ?? []).length;
  const closes = (contents.match(/\}/g) ?? []).length;
  if (opens !== closes) return "Unbalanced braces in Sieve script.";
  return null;
}

/**
 * The generic set, over one type's node list.
 *
 * `onDestroy` is a guard for the destroy path, and it exists for one caller: a
 * **folder** in Stalwart's files is refused when a destroy does not carry
 * `onDestroyRemoveChildren` and the folder still holds something, which is what
 * makes a merge's last step safe -- it never asks a folder to go with its
 * contents, so a folder it did not empty stops the merge instead of vanishing
 * with whatever landed in it meanwhile. A guard rather than a throw, because the
 * refusal belongs against that id in `notDestroyed` and nowhere else, exactly as
 * a create's refusal sits in `notCreated`.
 */
function genericSet(
  list: Obj[],
  prefix: string,
  onCreate: ((o: Obj) => void) | undefined,
  type: string,
  onDestroy?: (o: Obj, a: Obj) => SetError | undefined,
  onUpdate?: (o: Obj, patch: Obj) => void,
) {
  return (a: Obj) => {
    /* Compare-and-set first, before anything is touched: a stale `ifInState`
       refuses the whole call, so nothing this request asked for happens. */
    checkIfInState(a, type);
    const created: Obj = {};
    const updated: Obj = {};
    const destroyed: string[] = [];
    const notCreated: Obj = {};
    const notUpdated: Obj = {};
    const notDestroyed: Obj = {};
    for (const [cid, obj] of Object.entries((a.create as Obj) ?? {})) {
      const id = `${prefix}${randomUUID().slice(0, 6)}`;
      const o = { ...(obj as Obj), id };
      try {
        onCreate?.(o);
      } catch (err) {
        if (!(err instanceof SetError)) throw err;
        notCreated[cid] = err.toJSON();
        continue;
      }
      list.push(o);
      created[cid] = { id };
    }
    for (const [id, patch] of Object.entries((a.update as Obj) ?? {})) {
      const o = list.find((x) => x.id === id);
      if (o) {
        try {
          onUpdate?.(o, patch as Obj);
        } catch (err) {
          if (!(err instanceof SetError)) throw err;
          notUpdated[id] = err.toJSON();
          continue;
        }
        applyPatch(o, patch as Obj);
        updated[id] = null;
      } else {
        // RFC 8620 §5.3: an update naming an id the account does not hold is a
        // `notFound`, not a silent success. A mock that ignored it would let a
        // client that read a stale id look correct against a server that would
        // have refused.
        notUpdated[id] = { type: "notFound" };
      }
    }
    for (const id of (a.destroy as string[]) ?? []) {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) {
        notDestroyed[id] = { type: "notFound" };
        continue;
      }
      const refusal = onDestroy?.(list[i]!, a);
      if (refusal) {
        notDestroyed[id] = refusal.toJSON();
        continue;
      }
      list.splice(i, 1);
      destroyed.push(id);
    }
    return setResp(accountOf(a), type, {
      created,
      updated,
      destroyed,
      ...(Object.keys(notCreated).length ? { notCreated } : {}),
      ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
      ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
    });
  };
}

/* ---------- calendar events ---------- */

/**
 * Enough of an iCalendar reader to stand in for Stalwart's.
 *
 * It reads per VEVENT rather than across the whole file, because a file is the
 * case an emailed invitation never was: an export carries a year of them, and a
 * regex over the whole text would find the first DTSTART and call that the
 * answer. One event still comes back as a bare object, the shape this returned
 * when an invitation was all it had to handle.
 *
 * The synthetic organiser and attendee only go on events that arrived with a
 * METHOD. Those are scheduling messages, which is what the invitation fixtures
 * are; a plain export is not addressed to anyone, and inventing participants
 * for it would make imported events look like invitations nobody sent.
 */
function calendarEventParse(a: Obj) {
  const parsed: Obj = {};
  const notParsable: string[] = [];
  for (const b of a.blobIds as string[]) {
    const blob = blobOf(accountOf(a), b);
    if (!blob) {
      notParsable.push(b);
      continue;
    }
    const text = blob.data.toString();
    const field = (src: string, k: string) =>
      new RegExp(`^${k}[^:\r\n]*:(.*)$`, "m").exec(src)?.[1]?.trim();
    const method = field(text, "METHOD");
    const bodies = text.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? [];
    const events = bodies.map((body) => {
      const g = (k: string) => field(body, k);
      const ds = g("DTSTART") ?? "20260101T000000Z";
      const de = g("DTEND") ?? ds;
      const toLocal = (s: string) =>
        `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:00`;
      const start = new Date(`${toLocal(ds)}Z`);
      const end = new Date(`${toLocal(de)}Z`);
      return {
        "@type": "Event",
        uid: g("UID"),
        title: g("SUMMARY"),
        start: toLocal(ds),
        timeZone: "Etc/UTC",
        duration: `PT${Math.round((end.getTime() - start.getTime()) / 60000)}M`,
        method,
        locations: g("LOCATION") ? { l: { name: g("LOCATION") } } : undefined,
        participants: method
          ? {
              org: {
                name: "Ada Lovelace",
                calendarAddress: "mailto:ada@example.org",
                roles: { owner: true },
              },
              me: {
                name: "Demo User",
                calendarAddress: `mailto:${USER}`,
                roles: { attendee: true, required: true },
                participationStatus: "needs-action",
              },
            }
          : undefined,
      };
    });
    if (!events.length) {
      notParsable.push(b);
      continue;
    }
    parsed[b] = events.length === 1 ? events[0] : events;
  }
  return { accountId: ACCOUNT, parsed, notParsable };
}

/**
 * `CalendarEvent/set`, including the synthetic-id handling 0.16.20 added.
 *
 * An update or destroy aimed at an occurrence does not touch the series: it
 * writes a `recurrenceOverrides` entry keyed by that date, exactly as Stalwart
 * does — `{ excluded: true }` for a destroy, the patch merged in for an update.
 *
 * The refusals are the point of reproducing this at all:
 *
 * - a base event and one of its instances in the same request is refused, both
 *   ids at once, because the server cannot apply them in a defined order;
 * - the same id twice is "Duplicate event id.";
 * - the ten event-level properties are refused with `invalidProperties`;
 * - and the twelve inherited ones are dropped in silence, with the response
 *   still saying the update succeeded. A mock that applied them would let a
 *   client that sends them look correct everywhere except a real server.
 */
function calendarEventSet(a: Obj) {
  /* CalendarEvent is an account-wide set like any other, so a conditional
     write is honoured here too (see `checkIfInState`). */
  checkIfInState(a, "CalendarEvent");
  /* Writes go to whichever account owns the calendar, so events land in that
     account's list (own, or a group's) rather than always the demo's. */
  const events = eventsFor(a.accountId);
  const created: Obj = {};
  const updated: Obj = {};
  const destroyed: string[] = [];
  const notCreated: Obj = {};
  const notUpdated: Obj = {};
  const notDestroyed: Obj = {};

  /*
   * An account that may not send invitations refuses the whole request the
   * moment it asks for them, and refuses it per object rather than as a method
   * error. Confirmed live on 0.16.21 for all three of create, update and
   * destroy; the same requests with the flag absent or false went through.
   * The flag alone decides it — the server does not first check whether the
   * event has anyone to notify.
   */
  if (NO_SCHEDULING_SEND && a.sendSchedulingMessages === true) {
    const denied = () => new SetError("forbidden", SCHEDULING_FORBIDDEN).toJSON();
    for (const cid of Object.keys((a.create as Obj) ?? {})) notCreated[cid] = denied();
    for (const id of Object.keys((a.update as Obj) ?? {})) notUpdated[id] = denied();
    for (const id of (a.destroy as string[]) ?? []) notDestroyed[id] = denied();
    return setResp(accountOf(a), "CalendarEvent", {
      created,
      updated,
      destroyed,
      ...(Object.keys(notCreated).length ? { notCreated } : {}),
      ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
      ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
    });
  }

  for (const [cid, obj] of Object.entries((a.create as Obj) ?? {})) {
    const o: Obj = { ...(obj as Obj), id: `ev${randomUUID().slice(0, 6)}` };
    // Stalwart 0.16 rejects the RFC 8984 array outright and silently discards
    // participants addressed the RFC 8984 way. The mock did neither, which is
    // how #26 and #30 reached a live server unnoticed — so it does both.
    if (o.recurrenceRules) {
      notCreated[cid] = new SetError("invalidProperties", "Invalid property.", [
        "recurrenceRules",
      ]).toJSON();
      continue;
    }
    const parts = o.participants as Record<string, Obj> | undefined;
    if (parts && Object.values(parts).some((p) => !p.calendarAddress))
      delete o.participants;
    if (o.replyTo && !o.organizerCalendarAddress) delete o.replyTo;
    o.uid = o.uid ?? randomUUID();
    events.push(o);
    created[cid] = { id: o.id };
  }

  const updates = Object.entries((a.update as Obj) ?? {});
  const destroys = ((a.destroy as string[]) ?? []).slice();
  const seen = new Set<string>();

  /* A base and one of its instances cannot be settled in the same request. */
  const baseOf = (id: string): string | null => {
    const r = resolveEvent(events, id);
    return r ? (r.base.id as string) : null;
  };
  const touched = new Map<string, { base: string[]; instance: string[] }>();
  for (const id of [...updates.map(([id]) => id), ...destroys]) {
    const b = baseOf(id);
    if (!b) continue;
    const entry = touched.get(b) ?? { base: [], instance: [] };
    (parseSyntheticId(id) ? entry.instance : entry.base).push(id);
    touched.set(b, entry);
  }
  const conflicted = new Set<string>();
  for (const [, e] of touched) {
    if (e.base.length && e.instance.length)
      for (const id of [...e.base, ...e.instance]) conflicted.add(id);
  }
  const conflict = () =>
    new SetError(
      "invalidProperties",
      "A base event and its instances cannot be modified in the same request.",
      ["id"],
    ).toJSON();

  for (const [id, patch] of updates) {
    if (conflicted.has(id)) {
      notUpdated[id] = conflict();
      continue;
    }
    if (seen.has(id)) {
      notUpdated[id] = new SetError("invalidProperties", "Duplicate event id.", [
        "id",
      ]).toJSON();
      continue;
    }
    seen.add(id);
    const resolved = resolveEvent(events, id);
    if (!resolved) {
      notUpdated[id] = { type: "notFound" };
      continue;
    }
    if (!resolved.occ) {
      applyPatch(resolved.base, patch as Obj);
      updated[id] = null;
      continue;
    }
    const { rejected, applied } = splitOccurrencePatch(patch as Obj);
    if (rejected) {
      notUpdated[id] = new SetError(
        "invalidProperties",
        "This property cannot be modified on a single occurrence.",
        [rejected],
      ).toJSON();
      continue;
    }
    writeOverride(resolved.base, resolved.occ, applied);
    updated[id] = null;
  }

  for (const id of destroys) {
    if (conflicted.has(id)) {
      notDestroyed[id] = conflict();
      continue;
    }
    const resolved = resolveEvent(events, id);
    if (!resolved) {
      notDestroyed[id] = { type: "notFound" };
      continue;
    }
    if (resolved.occ) {
      // One date off a series, which is an override rather than a deletion.
      writeOverride(resolved.base, resolved.occ, { excluded: true }, true);
      destroyed.push(id);
      continue;
    }
    const i = events.findIndex((x) => x.id === id);
    if (i >= 0) {
      events.splice(i, 1);
      destroyed.push(id);
    }
  }

  const res = setResp(accountOf(a), "CalendarEvent", {
    created,
    updated,
    destroyed,
    ...(Object.keys(notCreated).length ? { notCreated } : {}),
    ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
    ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
  });
  /*
   * The calendar's own change log, which the agent reads to wake a rule
   * (ADR 0038). Recorded from the answer's ids, never the request's keys, and
   * only when the state moved: a refused write is not a change, and a log entry
   * the reading cannot resolve would open a run on nothing.
   */
  if (res.newState !== res.oldState)
    calendarChanges.record(
      String(a.accountId ?? ACCOUNT),
      {
        created: Object.values(created)
          .map((one) =>
            typeof one === "object" && one !== null
              ? (one as { id?: unknown }).id
              : undefined,
          )
          .filter((id): id is string => typeof id === "string"),
        updated: Object.keys(updated),
        destroyed,
      },
      String(res.newState),
    );
  return res;
}

/**
 * Merge a patch into the override for one date.
 *
 * Stalwart fills `start` and `duration` in when the patch leaves them out, so
 * an override always carries its own timing; the mock does the same, or a
 * client could depend on inheriting them and be right only here.
 */
function writeOverride(base: Obj, occ: Occurrence, patch: Obj, replace = false) {
  const overrides = (base.recurrenceOverrides as Record<string, Obj> | undefined) ?? {};
  const existing = replace ? {} : (overrides[occ.recurrenceId] ?? {});
  const next: Obj = { ...existing };
  if (!replace) {
    if (!("start" in next)) next.start = occ.start;
    if (!("duration" in next) && base.duration) next.duration = base.duration;
  }
  applyPatch(next, patch);
  overrides[occ.recurrenceId] = next;
  base.recurrenceOverrides = overrides;
}

/* ---------- submissions ---------- */
/**
 * Held messages, the way Stalwart models them: `sendAt` is derived from the
 * envelope's FUTURERELEASE parameter rather than set by the client, and
 * `undoStatus` reports whether the message is still in the queue.
 */
const submissions: Obj[] = [];

function submissionView(sub: Obj): Obj {
  return { ...sub, undoStatus: undoStatusOf(sub, now()) };
}

function matchSubmissionFilter(sub: Obj, f: Obj | undefined): boolean {
  if (!f) return true;
  if (f.undoStatus && undoStatusOf(sub, now()) !== f.undoStatus) return false;
  if (
    Array.isArray(f.emailIds) &&
    !(f.emailIds as string[]).includes(sub.emailId as string)
  )
    return false;
  if (
    Array.isArray(f.identityIds) &&
    !(f.identityIds as string[]).includes(sub.identityId as string)
  )
    return false;
  return true;
}

/**
 * Stalwart's account registry, as `x:Account` answers it — the mock's slice of
 * the one shape membership is readable in.
 *
 * A real 0.16 server exposes membership from the account side only: every
 * account carries `memberGroupIds`, a group carries no member list at all, and
 * `x:Group/get` is `unknownMethod` (live on 0.16.21, 2026-09-13). The demo
 * account is in both group mailboxes the session lists, and the agent is in
 * the first, which is what a grant looks like from the registry.
 */
const ACCOUNT_REGISTRY: Obj[] = [
  {
    id: ACCOUNT,
    "@type": "User",
    name: USER,
    emailAddress: USER,
    locale: DIRECTORY_LOCALE,
    timeZone: null,
    memberGroupIds: { [GROUP_ACCOUNT]: true, [GROUP2_ACCOUNT]: true },
  },
  {
    id: SHARED_ACCOUNT,
    "@type": "User",
    name: "shared@example.org",
    emailAddress: "shared@example.org",
    locale: null,
    timeZone: null,
    memberGroupIds: {},
  },
  {
    id: GROUP_ACCOUNT,
    "@type": "Group",
    name: "team@example.org",
    emailAddress: "team@example.org",
    memberGroupIds: {},
  },
  {
    id: GROUP2_ACCOUNT,
    "@type": "Group",
    name: "legal@example.org",
    emailAddress: "legal@example.org",
    memberGroupIds: {},
  },
  {
    id: TARGET_ACCOUNT,
    "@type": "User",
    name: TARGET_USER,
    emailAddress: TARGET_USER,
    locale: null,
    timeZone: null,
    memberGroupIds: {},
  },
  {
    id: AGENT_ACCOUNT,
    "@type": "User",
    name: AGENT_ADDRESS,
    emailAddress: AGENT_ADDRESS,
    locale: DIRECTORY_LOCALE,
    timeZone: null,
    memberGroupIds: { [GROUP_ACCOUNT]: true },
  },
];

/**
 * The search bar's text against one event, by whole word, as a live server
 * matches it: every word of the query is a word of the title, the description
 * or a location's name.
 */
function eventMatchesText(e: Obj, text: string): boolean {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const wanted = words(text);
  if (!wanted.length) return false;
  const locations = Object.values((e.locations as Obj | undefined) ?? {}).map((l) =>
    String((l as Obj).name ?? ""),
  );
  const have = new Set(
    words([String(e.title ?? ""), String(e.description ?? ""), ...locations].join(" ")),
  );
  return wanted.every((w) => have.has(w));
}

const handlers: Record<string, Handler> = {
  // 0.16 exposes the account locale here, under a permission ordinary users
  // actually have (unlike x:Account below, which needs sysAccountGet).
  "x:AccountSettings/get": (a) => {
    const ids = (a.ids as string[] | null) ?? ["singleton"];
    const list = ids
      .filter((id) => id === "singleton")
      .map((id) => ({ id, locale: DIRECTORY_LOCALE, timeZone: null, description: null }));
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountOf(a), "x:AccountSettings"),
      list: list.map((x) => pick(x, a.properties as string[] | null)),
      notFound: ids.filter((id) => id !== "singleton"),
    };
  },
  /*
   * Stalwart's directory extension: the client reads the account locale from
   * here, and membership in the one direction the registry has it.
   *
   * Asked of a real Stalwart 0.16 server by
   * `scripts/probe-group-membership.mjs`, which writes nothing (answered
   * 2026-09-13; re-ask before relying on it): that `x:Group/get` and
   * `x:Group/query` are `unknownMethod` and a
   * group record carries no member list; that an account record carries
   * `memberGroupIds`; that `x:Account/query` answers a `memberGroupIds` filter
   * with the group's members' ids and refuses `groupId` and `memberOf` with
   * `unsupportedFilter`; and that a credential without
   * `sysAccountGet`/`sysAccountQuery` is refused with a **method-level**
   * `forbidden` inside an HTTP 200.
   */
  "x:Account/get": (a) => {
    if (!accountRegistryGate.open)
      throw new MethodError("forbidden", "You are not authorized to perform this action");
    const ids = a.ids as string[] | null | undefined;
    const wanted =
      ids === null || ids === undefined ? ACCOUNT_REGISTRY.map((r) => String(r.id)) : ids;
    const list = wanted
      .map((id) => ACCOUNT_REGISTRY.find((r) => r.id === id))
      .filter((r) => r !== undefined)
      .map((r) => pick(r as Obj, a.properties as string[] | null));
    return {
      accountId: a.accountId ?? ACCOUNT,
      state: stateOf(accountOf(a), "x:Account"),
      list,
      notFound: wanted.filter((id) => !ACCOUNT_REGISTRY.some((r) => r.id === id)),
    };
  },
  // The only membership filter the registry implements: a real server refuses
  // `groupId` and `memberOf` with `unsupportedFilter` (live, 2026-09-13).
  "x:Account/query": (a) => {
    if (!accountRegistryGate.open)
      throw new MethodError("forbidden", "You are not authorized to perform this action");
    const filter = (a.filter as Obj | undefined) ?? {};
    for (const key of Object.keys(filter))
      if (key !== "memberGroupIds")
        throw new MethodError(
          "unsupportedFilter",
          `Filter on property ${key} is not supported or invalid`,
        );
    const group = filter.memberGroupIds;
    const ids = (
      typeof group === "string"
        ? ACCOUNT_REGISTRY.filter((r) =>
            Object.keys((r.memberGroupIds as Obj | undefined) ?? {}).includes(group),
          )
        : ACCOUNT_REGISTRY
    ).map((r) => String(r.id));
    return {
      accountId: a.accountId ?? ACCOUNT,
      queryState: stateOf(accountOf(a), "x:Account"),
      canCalculateChanges: false,
      position: 0,
      ids: typeof a.limit === "number" ? ids.slice(0, a.limit) : ids,
      ...(a.calculateTotal ? { total: ids.length } : {}),
    };
  },
  "Mailbox/get": (a) =>
    hideShareWithUnlessAsked(
      a,
      genericGet(mailboxesFor(a.accountId), "Mailbox")(a) as { list: Obj[] },
    ) as never,
  "Mailbox/set": (a) => {
    /* Folder management runs on whichever account is active -- the reader's
       own, or the group mailbox they opened -- so the set must find the
       folder in that account's tree, not always in the demo's. */
    const r = genericSet(
      mailboxesFor(a.accountId),
      "m",
      (o) =>
        Object.assign(o, {
          ...mb(o.id as string, o.name as string, null, (o.parentId as string) ?? null),
          ...o,
        }),
      "Mailbox",
    )(a);
    recount();
    return r;
  },
  "Mailbox/changes": (a) => ({
    accountId: String(a.accountId ?? ACCOUNT),
    oldState: "1",
    newState: stateOf(accountOf(a), "Mailbox"),
    hasMoreChanges: false,
    created: [],
    updated: [],
    destroyed: [],
  }),
  "Email/query": (a) => {
    let list = emailsFor(a.accountId).filter((e) => matchFilter(e, a.filter as Obj));
    /*
     * Honour the sort rather than always answering newest-first: ignoring it
     * reproduces the one shape of wrongness a client cannot detect -- a server
     * that silently returns a different order from the one asked for.
     */
    const sort = (a.sort as Obj[] | undefined) ?? [
      { property: "receivedAt", isAscending: false },
    ];
    if (NO_KEYWORD_SORT && sort.some((c) => String(c.property) === "hasKeyword")) {
      // A method-level failure, the way a real server refuses an optional sort:
      // the whole call fails rather than the sort being quietly dropped.
      throw new MethodError("unsupportedSort", "Sorting on hasKeyword is not supported.");
    }
    list.sort((x, y) => {
      for (const c of sort) {
        const asc = c.isAscending !== false;
        const cmp = compareBy(x, y, String(c.property), c.keyword as string | undefined);
        if (cmp !== 0) return asc ? cmp : -cmp;
      }
      return 0;
    });
    if (a.collapseThreads) {
      const seen = new Set<string>();
      list = list.filter((e) => {
        const t = e.threadId as string;
        if (seen.has(t)) return false;
        seen.add(t);
        return true;
      });
    }
    const { position: pos, limit } = queryPaging(a);
    const page = limit ?? 50;
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      queryState: stateOf(accountOf(a), "Email"),
      canCalculateChanges: false,
      position: pos,
      ids: list.slice(pos, pos + page).map((e) => e.id),
      ...(a.calculateTotal ? { total: list.length } : {}),
      limit: page,
    };
  },
  /*
   * A header property's form is checked before the read, and a form the header
   * does not admit refuses the whole call (`is_allowed_form`, `email/get.rs` on
   * v1.0.0). Live-verified: `header:List-Unsubscribe:asText` answered
   * `invalidArguments`, which is how a 0.16-era property list broke every
   * `Email/get` on 1.0. `asRaw` is admitted for every header and is not listed.
   */
  "Email/get": (a) => {
    for (const property of [
      ...((a.properties as string[]) ?? []),
      ...((a.bodyProperties as string[]) ?? []),
    ])
      if (formRefused(property))
        throw new MethodError("invalidArguments", `Invalid property ${property}`);
    return genericGet(emailsFor(a.accountId), "Email")(a);
  },
  /*
   * Real changes, not an empty answer.
   *
   * Three empty arrays whatever had happened would leave the client's whole
   * reconciliation path -- `Email/changes`, then deciding what to do with what
   * came back -- never exercised here, and a bug living in that path is then
   * unreproducible against the mock. The log below is what the real server can
   * answer from.
   */
  "Email/changes": (a) => {
    /* One account's changes, not the mock's whole log: a real server answers
       per account, and one account's rail must not carry another's mail. */
    const accountId = String(a.accountId ?? ACCOUNT);
    const relevant = emailChanges.since(accountId, a.sinceState);
    if (!relevant) throw cannotCalculateChanges("Email");
    return pageChanges(accountId, "Email", relevant, a.sinceState, a.maxChanges);
  },
  "Email/set": (a) => {
    const list = emailsFor(a.accountId);
    const r = genericSet(
      list,
      "e",
      (o) => {
        /*
         * RFC 8621 gives a created `Email` no keywords, and a real server stores
         * it with none; every unread count below reads `keywords.$seen`, so a
         * create that leaves the property out must be given `{}` here, where the
         * object is made: otherwise it fails the whole call with `serverFail`.
         */
        o.keywords = (o.keywords as Obj | undefined) ?? {};
        /*
         * A message lands in mailboxes, and the account must have them: an
         * account the session lists without a mailbox tree — the folder share,
         * which is not a mailbox a reader can open — is refused here, the way a
         * real server refuses a create into a mailbox that is not there. Left
         * unchecked, the mock accepted the write, handed back an id and stored
         * the message nowhere it could be read: a client that "delivered" into
         * such an account looked correct here and would have been refused on a
         * real server.
         */
        const boxes = new Set(mailboxesFor(a.accountId).map((box) => String(box.id)));
        const named = Object.keys((o.mailboxIds as Obj | undefined) ?? {});
        if (!named.length)
          throw new SetError(
            "invalidProperties",
            "A message is in at least one mailbox, and this create names none.",
            ["mailboxIds"],
          );
        for (const id of named)
          if (!boxes.has(id))
            throw new SetError(
              "invalidProperties",
              `"${id}" is not a mailbox of this account.`,
              ["mailboxIds"],
            );
        const bv = (o.bodyValues as Record<string, { value: string }>) ?? {};
        /*
         * A part names its body one of two ways: `bodyValues` when the caller is
         * supplying it (a draft being created), or `blobId` when the message is
         * already stored. This walk only collected the first, so every part of a
         * body read the second way was dropped from `textBody`/`htmlBody` — and
         * a body with no parts is a message the view renders empty, in dev only,
         * where the real server sends it.
         */
        const bodyTextOf = (p: Obj): string =>
          (p.partId ? bv[p.partId as string]?.value : undefined) ??
          (p.blobId
            ? (blobOf(accountOf(a), p.blobId as string)?.data.toString() ?? "")
            : "");
        const walk = (p: Obj | undefined, acc: Obj[]) => {
          if (!p) return;
          const inline = p.partId ? bv[p.partId as string] : undefined;
          if (inline)
            acc.push({
              ...p,
              blobId: putBlob(accountOf(a), inline.value, p.type as string),
              size: inline.value.length,
            });
          else if (p.blobId) acc.push({ ...p, size: bodyTextOf(p).length });
          (p.subParts as Obj[] | undefined)?.forEach((s) => walk(s, acc));
        };
        const parts: Obj[] = [];
        walk(o.bodyStructure as Obj, parts);
        o.textBody = parts.filter((p) => p.type === "text/plain");
        o.htmlBody = parts.filter((p) => p.type === "text/html");
        o.attachments = [];
        const collect = (p: Obj | undefined) => {
          if (!p) return;
          if (p.blobId && !p.partId && p.type !== "multipart/mixed")
            (o.attachments as Obj[]).push({ ...p, size: p.size ?? 0 });
          (p.subParts as Obj[] | undefined)?.forEach(collect);
        };
        collect(o.bodyStructure as Obj);
        o.hasAttachment = (o.attachments as Obj[]).length > 0;
        o.threadId = o.inReplyTo
          ? (list.find(
              (e) =>
                (e.messageId as string[] | null)?.[0] === (o.inReplyTo as string[])[0],
            )?.threadId ?? `t${o.id}`)
          : `t${o.id}`;
        o.receivedAt = new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z");
        o.size = 2000;
        /*
         * The preview is the opening of the message, and it read a body part
         * called `text` — an id no real `bodyStructure` ever carries, so it was
         * always empty. It is the first text part's body, however that part
         * named it.
         */
        const firstText = (o.textBody as Obj[]).find((p) => bodyTextOf(p).length > 0);
        o.preview = (firstText ? bodyTextOf(firstText) : "").slice(0, 100);
        o.messageId = [`${o.id}@mock`];
        o.blobId = putBlob(
          accountOf(a),
          `Subject: ${o.subject}\r\n\r\n${bv.text?.value ?? ""}`,
          "message/rfc822",
        );
        /* Every attachment becomes a part of the message's own blob, the way a
           real server stores one: what was uploaded is the part, and the id the
           message answers with is the section (see `putSection`). */
        o.attachments = (o.attachments as Obj[]).map((p) => {
          const part = blobOf(accountOf(a), p.blobId as string);
          return {
            ...p,
            blobId: putSection(
              accountOf(a),
              o.blobId as string,
              part?.data ?? Buffer.alloc(0),
              String(p.type ?? "application/octet-stream"),
            ),
            size: part?.data.length ?? p.size,
          };
        });
      },
      "Email",
    )(a);
    recount();
    /*
     * The change is visible at the state the set left behind: record that
     * state, so a client asking from the state it read before is told what
     * arrived. Nothing is bumped here -- `setResp` already moved the Email
     * state, and a second bump would put the change beyond the state the
     * client is handed.
     *
     * What is recorded is the *answer's* ids, never the request's keys: an
     * update refused `notFound` or `invalidProperties` is announced as written
     * otherwise, and a reconciler fetches an id nobody wrote, or believes a
     * refused write landed. And a set that changed nothing records nothing --
     * `setResp` left the state where it was, so an entry at that state is a
     * change every reader is told about and none of them can find.
     */
    if (r.newState !== r.oldState) {
      emailChanges.record(
        String(a.accountId ?? ACCOUNT),
        {
          created: Object.values((r.created ?? {}) as Record<string, { id: string }>).map(
            (x) => x.id,
          ),
          updated: Object.keys((r.updated as Obj) ?? {}),
          destroyed: (r.destroyed as string[] | undefined) ?? [],
        },
        String(r.newState),
      );
    }
    /* A real server pushes a state change after a set, and the client acts on
       it -- `Email/changes` runs and the store reconciles what came back. The
       mock stayed silent, so that whole path never ran here and a bug living
       in it could not be reproduced: marking a message read went round the
       server and back on the live instance, and did nothing at all on the mock
       (#100). Announced now, the way Stalwart does. */
    broadcast(["Email", "Mailbox", "Thread"], (a.accountId as string) ?? ACCOUNT);
    return r;
  },
  /*
   * Mail arriving in an account -- the only way a message gets in here: the
   * mock has no MTA, so a test delivers with the same method the client uses to
   * put a message it already has into a mailbox.
   *
   * A real 0.16 server parses that blob into the Email object: subject,
   * addresses, size, preview and the body a `text`/`body` filter matches all
   * come from the message itself, never from the request. A stub object with
   * none of them leaves a mail filter with nothing to match incoming mail on,
   * so the mock reads the same fields out of a small subset of RFC 5322
   * (see `parseRawMessage`, which says what it does not decode), and it
   * announces the arrival the way a delivery would: a change log entry and a
   * state change. Mail that lands silently is mail no reader of
   * `Email/changes` ever sees.
   */
  "Email/import": (a) => {
    const created: Obj = {};
    const list = emailsFor(a.accountId);
    const arrived: string[] = [];
    for (const [cid, spec] of Object.entries((a.emails as Obj) ?? {})) {
      const s = spec as Obj;
      const id = `e${counter++}`;
      const raw = blobOf(accountOf(a), s.blobId)?.data.toString() ?? "";
      const parsed = parseRawMessage(raw);
      const textBlob = putBlob(accountOf(a), parsed.text, "text/plain");
      list.push({
        id,
        blobId: s.blobId,
        threadId: `t${id}`,
        mailboxIds: s.mailboxIds,
        keywords: s.keywords ?? {},
        size: raw.length,
        receivedAt: new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z"),
        subject: parsed.subject,
        from: parsed.from,
        to: parsed.to,
        cc: parsed.cc,
        preview: parsed.text.slice(0, 120).replace(/\n/g, " "),
        hasAttachment: false,
        messageId: [parsed.messageId ?? `${id}@mock`],
        textBody: [
          {
            partId: "1",
            blobId: textBlob,
            size: parsed.text.length,
            name: null,
            type: "text/plain",
            charset: "utf-8",
            disposition: null,
            cid: null,
          },
        ],
        htmlBody: [],
        attachments: [],
        bodyValues: {
          "1": { value: parsed.text, isEncodingProblem: false, isTruncated: false },
        },
      });
      created[cid] = { id };
      arrived.push(id);
    }
    recount();
    const res = setResp(accountOf(a), "Email", { created });
    emailChanges.record(
      String(a.accountId ?? ACCOUNT),
      { created: arrived },
      String(res.newState),
    );
    if (arrived.length)
      broadcast(["Email", "Mailbox", "Thread"], (a.accountId as string) ?? ACCOUNT);
    return res;
  },
  "Thread/get": (a) => {
    const ids = a.ids as string[];
    const list = ids
      .map((id) => ({
        id,
        emailIds: emailsFor(a.accountId)
          .filter((e) => e.threadId === id)
          .sort((x, y) => String(x.receivedAt).localeCompare(String(y.receivedAt)))
          .map((e) => e.id),
      }))
      .filter((t) => t.emailIds.length);
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountOf(a), "Thread"),
      list,
      notFound: ids.filter((id) => !list.some((t) => t.id === id)),
    };
  },
  // Stalwart 0.16 registry objects backing self-service credentials. The
  // object they read and write is the *authenticating principal's* — the mock
  // knows two principals, and each has its own password, 2FA state and app
  // passwords.
  "x:AccountPassword/get": (a, who) => {
    const st = principalState(who.username);
    return {
      accountId: ACCOUNT,
      state: stateOf(accountOf(a), "x:AccountPassword"),
      list: [
        {
          id: "singleton",
          otpAuth: { otpUrl: st.otpUrl ? MASKED : null, otpCode: null },
        },
      ],
      notFound: [],
    };
  },
  "x:AccountPassword/set": (a, who) => {
    /* The password record is a registry object with its own state, so the
       change-password flow can be made conditional like everything else. */
    checkIfInState(a, "x:AccountPassword");
    const st = principalState(who.username);
    const patch = (a.update as Obj)?.singleton as Obj | undefined;
    if (!patch) return setResp(accountOf(a), "x:AccountPassword", { updated: {} });
    const current = patch.currentSecret as string | undefined;
    const code = (patch["otpAuth/otpCode"] ??
      (patch.otpAuth as Obj | undefined)?.otpCode) as string | undefined;
    if (!current) {
      return setResp(accountOf(a), "x:AccountPassword", {
        notUpdated: {
          singleton: {
            type: "forbidden",
            description:
              "Current secret must be provided to change the password or OTP auth.",
          },
        },
      });
    }
    if (current !== st.password) {
      return setResp(accountOf(a), "x:AccountPassword", {
        notUpdated: {
          singleton: { type: "forbidden", description: "Current secret is incorrect." },
        },
      });
    }
    if (st.otpUrl && !code) {
      return setResp(accountOf(a), "x:AccountPassword", {
        notUpdated: {
          singleton: {
            type: "forbidden",
            description:
              "Current OTP code is required to change the password or OTP auth.",
          },
        },
      });
    }
    if (st.otpUrl && !checkOtpFor(st, code!)) {
      return setResp(accountOf(a), "x:AccountPassword", {
        notUpdated: {
          singleton: { type: "forbidden", description: "Current secret is incorrect." },
        },
      });
    }
    const secret = patch.secret as string | undefined;
    if (secret !== undefined && secret !== MASKED) {
      if (secret.length < 8) {
        return setResp(accountOf(a), "x:AccountPassword", {
          notUpdated: {
            singleton: {
              type: "invalidProperties",
              properties: ["secret"],
              description: "Password must be at least 8 characters long.",
            },
          },
        });
      }
      st.password = secret;
    }
    if ("otpAuth/otpUrl" in patch) {
      const url = patch["otpAuth/otpUrl"] as string | null;
      if (url !== MASKED) st.otpUrl = url;
    }
    return setResp(accountOf(a), "x:AccountPassword", { updated: { singleton: null } });
  },
  /*
   * Push subscriptions. The JMAP half can be modelled; delivery cannot -- that
   * runs through the browser vendor's real push service, so nothing local will
   * ever make a notification appear.
   *
   * What is worth reproducing is the handshake, because it is the part that
   * fails quietly: a subscription is created unverified and stays silent until
   * the client echoes back a code the server pushed. A mock that marked one
   * verified on creation would let a client ship without ever implementing
   * that, and the symptom in production is "registered, and no notifications".
   */
  "PushSubscription/get": (a) => {
    const ids =
      (a.ids as string[] | null) ?? pushSubscriptions.map((s) => s.id as string);
    const list = pushSubscriptions.filter((s) => ids.includes(s.id as string));
    // `keys` is write-only in JMAP: the server never hands it back.
    return {
      accountId: ACCOUNT,
      state: stateOf(accountOf(a), "PushSubscription"),
      list: list.map((s) => {
        const { keys: _drop, ...rest } = s;
        return rest;
      }),
      notFound: ids.filter((i) => !list.some((s) => s.id === i)),
    };
  },
  "PushSubscription/set": (a) => {
    /* A subscription is a set like any other: `ifInState` decides it. */
    checkIfInState(a, "PushSubscription");
    const created: Obj = {};
    const notCreated: Obj = {};
    const updated: Obj = {};
    const notUpdated: Obj = {};
    const destroyed: string[] = [];
    for (const [cid, obj] of Object.entries((a.create as Obj) ?? {})) {
      const o = obj as Obj;
      const keys = (o.keys ?? {}) as Obj;
      // Stalwart 0.16 was fixed to accept the unpadded base64url the W3C Push
      // API produces; padding it would be the client inventing a shape.
      for (const k of ["p256dh", "auth"]) {
        const v = String(keys[k] ?? "");
        if (!v) {
          notCreated[cid] = {
            type: "invalidProperties",
            properties: ["keys"],
            description: `Missing ${k}.`,
          };
          break;
        }
        if (v.includes("=") || v.includes("+") || v.includes("/")) {
          notCreated[cid] = {
            type: "invalidProperties",
            properties: ["keys"],
            description: `${k} must be unpadded base64url.`,
          };
          break;
        }
      }
      if (notCreated[cid]) continue;
      if (!String(o.url ?? "").startsWith("https://")) {
        notCreated[cid] = {
          type: "invalidProperties",
          properties: ["url"],
          description: "Push endpoint must be https.",
        };
        continue;
      }
      // A filter condition with a null value is not a filter -- the real server
      // answers "Invalid filter" and refuses the whole subscription. Gilbert
      // shipped `inMailbox: null` meaning "the inbox", which meant nothing at
      // all here, and the mock accepted it happily. It does not any more.
      const badFilter = Object.entries((o.emailPush ?? {}) as Obj).find(([, cfg]) => {
        const f = ((cfg as Obj)?.filter ?? {}) as Obj;
        return Object.values(f).some((v) => v === null || v === undefined);
      });
      if (badFilter) {
        notCreated[cid] = {
          type: "invalidArguments",
          properties: ["emailPush"],
          description: "Invalid filter.",
        };
        continue;
      }
      // Keep every create, even one repeating a `deviceClientId`, and refuse
      // past the ceiling. A live 0.16.22 was seen to do both (2026-09-16): the
      // second create with the same device id leaves the first in place, and
      // the sixteenth is refused `overQuota`. Replacing on a repeated id would
      // make the account's limit unreachable here and hide the one path that
      // can hit it -- a client that renews by creating.
      if (pushSubscriptions.length >= MAX_PUSH_SUBSCRIPTIONS) {
        notCreated[cid] = {
          type: "overQuota",
          description:
            "There are too many subscriptions, please delete some before adding a new one.",
        };
        continue;
      }
      const deviceId = String(o.deviceClientId ?? "");
      const id = `ps${randomUUID().slice(0, 6)}`;
      /*
       * A subscription expires. Answering `expires: null` is the one shape that
       * makes the client's real problem invisible in development: JMAP puts a
       * ceiling of seven days on a push subscription and expects the client to
       * re-register before it lapses, so a client that never renews works
       * perfectly against a mock that never expires anything and goes silent a
       * week after being deployed. Seven days here, so "does this client
       * renew?" is a question the mock can answer.
       */
      const expires = new Date(now() + PUSH_TTL_MS).toISOString();
      pushSubscriptions.push({
        id,
        deviceClientId: deviceId,
        url: o.url,
        types: o.types ?? null,
        emailPush: o.emailPush ?? null,
        expires,
        keys,
        verified: false,
        code: `v${randomUUID().slice(0, 8)}`,
      });
      created[cid] = { id, expires };
    }
    for (const [id, patch] of Object.entries((a.update as Obj) ?? {})) {
      const s = pushSubscriptions.find((x) => x.id === id);
      if (!s) {
        notUpdated[id] = { type: "notFound" };
        continue;
      }
      const code = (patch as Obj).verificationCode;
      if (code !== undefined) {
        if (code !== s.code) {
          notUpdated[id] = {
            type: "invalidProperties",
            properties: ["verificationCode"],
            description: "Verification code does not match.",
          };
          continue;
        }
        s.verified = true;
      }
      // An expiry can be moved, which is what lets a client extend the
      // subscription it already has instead of registering another. The
      // server may shorten what is asked for, so what it keeps is the answer.
      const expires = (patch as Obj).expires;
      if (expires !== undefined) {
        if (typeof expires !== "string" || Number.isNaN(Date.parse(expires))) {
          notUpdated[id] = {
            type: "invalidProperties",
            properties: ["expires"],
            description: "expires must be a UTCDate.",
          };
          continue;
        }
        s.expires = new Date(
          Math.min(Date.parse(expires), now() + PUSH_TTL_MS),
        ).toISOString();
      }
      updated[id] = null;
    }
    for (const id of (a.destroy as string[]) ?? []) {
      const i = pushSubscriptions.findIndex((x) => x.id === id);
      if (i >= 0) {
        pushSubscriptions.splice(i, 1);
        destroyed.push(id);
      }
    }
    return setResp(accountOf(a), "PushSubscription", {
      created,
      notCreated,
      updated,
      notUpdated,
      destroyed,
    });
  },
  "x:AppPassword/get": (a, who) =>
    genericGet(principalState(who.username).appPasswords, "x:AppPassword")(a),
  "x:AppPassword/set": (a, who) => {
    /* The registry's own state, so a credential write is conditional too: a
       rotation built on a read is refused when somebody else moved first. */
    checkIfInState(a, "x:AppPassword");
    const st = principalState(who.username);
    const created: Obj = {};
    const destroyed: string[] = [];
    for (const [cid, obj] of Object.entries((a.create as Obj) ?? {})) {
      const id = `ap${randomUUID().slice(0, 6)}`;
      // Real app passwords carry their credential id, so the server can spot
      // one by its shape alone. Mirror that.
      const secret = `$app$${id}$${randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const row: Obj = {
        id,
        description: (obj as Obj).description ?? "App password",
        createdAt: new Date(now()).toISOString(),
        expiresAt: null,
        secret,
      };
      st.appPasswords.push(row);
      created[cid] = { id, secret, createdAt: row.createdAt };
    }
    for (const id of (a.destroy as string[]) ?? []) {
      const i = st.appPasswords.findIndex((x) => x.id === id);
      if (i >= 0) {
        st.appPasswords.splice(i, 1);
        destroyed.push(id);
      }
    }
    return setResp(accountOf(a), "x:AppPassword", { created, destroyed });
  },
  "Identity/get": (a) => genericGet(identitiesFor(a.accountId), "Identity")(a),
  "Identity/set": (a) => {
    /*
     * The conservative cap Gilbert writes for is 2047 bytes of UTF-8, not
     * characters: Stalwart 1.0 and up to 1.2.1 enforce `value.len() < 2048`, and
     * 1.2.2's configurable `maxSignatureSize` is not published to clients. The
     * mock keeps the strict floor so the client's 2 KB form is what is checked
     * here. Anything longer is refused **by name**, one entry at a time:
     * returning on the first over-long signature threw the rest of the request
     * away — a client saving two identities at once, one of them with a long
     * signature, got a 200 carrying a single refusal and no word about the
     * other, which it read as saved. RFC 8620 §5.3 requires every id in a set
     * to be accounted for in `created`/`updated` or `notCreated`/`notUpdated` —
     * never in neither.
     */
    const create = { ...((a.create as Obj) ?? {}) };
    const update = { ...((a.update as Obj) ?? {}) };
    const notCreated: Obj = {};
    const notUpdated: Obj = {};
    for (const [entries, refused] of [
      [create, notCreated],
      [update, notUpdated],
    ] as const) {
      for (const [key, obj] of Object.entries(entries)) {
        const over = ["htmlSignature", "textSignature"].find((prop) => {
          const v = (obj as Obj)[prop];
          return typeof v === "string" && Buffer.byteLength(v, "utf8") > 2047;
        });
        if (!over) continue;
        refused[key] = {
          type: "invalidProperties",
          properties: [over],
          description: "Invalid property.",
        };
        delete entries[key];
      }
    }
    /* The list the *request* named, not the demo user's: `Identity/get` reads
       per account (group and agent accounts have identities of their own), so
       a set that wrote the module-level list would answer 200 and change
       nothing the caller can see — which is how a group's signature edits
       silently did nothing. */
    const r = genericSet(
      identitiesFor(a.accountId),
      "i",
      (o) =>
        Object.assign(o, {
          replyTo: null,
          bcc: null,
          textSignature: "",
          htmlSignature: "",
          mayDelete: true,
          ...o,
        }),
      "Identity",
    )({ ...a, create, update });
    return {
      ...r,
      ...(Object.keys(notCreated).length
        ? { notCreated: { ...((r.notCreated as Obj) ?? {}), ...notCreated } }
        : {}),
      ...(Object.keys(notUpdated).length
        ? { notUpdated: { ...((r.notUpdated as Obj) ?? {}), ...notUpdated } }
        : {}),
    };
  },
  "EmailSubmission/get": (a) => {
    const ids = a.ids as string[] | null | undefined;
    const found = ids
      ? (ids.map((id) => submissions.find((x) => x.id === id)).filter(Boolean) as Obj[])
      : submissions;
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountOf(a), "EmailSubmission"),
      list: found.map((x) => pick(submissionView(x), a.properties as string[] | null)),
      notFound: ids ? ids.filter((id) => !submissions.some((x) => x.id === id)) : [],
    };
  },
  "EmailSubmission/query": (a) => {
    const list = submissions.filter((s) =>
      matchSubmissionFilter(s, a.filter as Obj | undefined),
    );
    list.sort((x, y) => String(x.sendAt).localeCompare(String(y.sendAt)));
    const pos = Number(a.position ?? 0);
    const limit = Number(a.limit ?? 50);
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      queryState: stateOf(accountOf(a), "EmailSubmission"),
      canCalculateChanges: false,
      position: pos,
      ids: list.slice(pos, pos + limit).map((s) => s.id),
      ...(a.calculateTotal ? { total: list.length } : {}),
      limit,
    };
  },
  "EmailSubmission/set": (a) => {
    /* A submission is a set on the account, and the send path is exactly where
       a confused client sends twice if a lost race is not refused. */
    checkIfInState(a, "EmailSubmission");
    const created: Obj = {};
    const notCreated: Obj = {};
    const updated: Obj = {};
    const notUpdated: Obj = {};
    /* Every email `onSuccessUpdateEmail` patched, so the move out of Drafts is
       announced below the way `Email/set` announces its own. */
    const patchedEmails: string[] = [];
    for (const [cid, raw] of Object.entries((a.create as Obj) ?? {})) {
      const sub = raw as Obj;
      const emailId = sub.emailId as string;
      const e = emailsFor(a.accountId).find((x) => x.id === emailId);
      if (!e) {
        notCreated[cid] = {
          type: "invalidProperties",
          properties: ["emailId"],
          description: "Blob for email not found.",
        };
        continue;
      }
      const hold = holdUntilOf(sub.envelope as Obj | undefined, now());
      if (Number.isNaN(hold)) {
        notCreated[cid] = {
          type: "invalidProperties",
          properties: ["envelope"],
          description: "Failed to parse mailFrom parameters.",
        };
        continue;
      }
      // Stalwart rejects MAIL FROM outright past its own limit.
      if (hold !== NO_HOLD && hold > now() + MAX_DELAYED_SEND * 1000) {
        notCreated[cid] = {
          type: "forbiddenMailFrom",
          description: `Server rejected MAIL-FROM: 501 5.5.4 Requested release time exceeds maximum of ${new Date(now() + MAX_DELAYED_SEND * 1000).toISOString()}.`,
        };
        continue;
      }
      // With the MTA extension off, the hold is dropped in silence.
      const sendAt = hold !== NO_HOLD && !NO_FUTURE_RELEASE ? hold : now();
      const recipients =
        (((sub.envelope as Obj | undefined)?.rcptTo as Obj[] | undefined) ?? []);
      const deliveryStatus: Obj = {};
      for (const recipient of recipients) {
        const address = recipient.email as string | undefined;
        if (address)
          deliveryStatus[address] = {
            smtpReply: "250 2.1.5 Queued",
            delivered: "queued",
            displayed: false,
          };
      }
      const rec: Obj = {
        id: `s${randomUUID().slice(0, 6)}`,
        identityId: sub.identityId ?? null,
        emailId,
        threadId: e.threadId ?? null,
        envelope: sub.envelope ?? null,
        sendAt: new Date(sendAt).toISOString(),
        undoStatus: null,
        deliveryStatus: Object.keys(deliveryStatus).length ? deliveryStatus : null,
      };
      submissions.push(rec);
      created[cid] = {
        id: rec.id,
        sendAt: rec.sendAt,
        undoStatus: undoStatusOf(rec, now()),
      };
      const patch = (a.onSuccessUpdateEmail as Obj)?.[`#${cid}`] as Obj | undefined;
      if (patch) {
        applyPatch(e, patch);
        patchedEmails.push(emailId);
      }
    }
    for (const [id, raw] of Object.entries((a.update as Obj) ?? {})) {
      const patch = raw as Obj;
      const sub = submissions.find((x) => x.id === id);
      if (!sub) {
        notUpdated[id] = { type: "notFound" };
        continue;
      }
      if (patch.undoStatus !== "canceled") {
        notUpdated[id] = {
          type: "invalidProperties",
          properties: ["undoStatus"],
          description: "Only cancellation is supported.",
        };
        continue;
      }
      const status = undoStatusOf(sub, now());
      if (status !== "pending") {
        notUpdated[id] = {
          type: "cannotUnsend",
          description:
            status === "canceled"
              ? "The message was already cancelled."
              : "The message has already been sent.",
        };
        continue;
      }
      sub.undoStatus = "canceled";
      updated[id] = null;
    }
    recount();
    /*
     * The send moved the email itself — out of Drafts, `$draft` cleared,
     * `$seen` set — through `onSuccessUpdateEmail`, and a mutation of an Email
     * is only real to a reader if the Email state moves with it. `Email/set`
     * announces its own writes the same way, and for the same reason: a change
     * watcher and a second session both read `Email/changes`, and a message
     * whose state never changed stays an unsent draft in the group's account
     * until something else happens to touch it.
     */
    if (patchedEmails.length) {
      const account = String(a.accountId ?? ACCOUNT);
      bumpState(account, "Email");
      emailChanges.record(account, { updated: patchedEmails }, stateOf(account, "Email"));
      broadcast(["Email", "Mailbox", "Thread"], account);
    }
    return setResp(accountOf(a), "EmailSubmission", {
      created,
      updated,
      ...(Object.keys(notCreated).length ? { notCreated } : {}),
      ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
    });
  },
  "MDN/send": (a) => {
    /*
     * RFC 9007's send, as Stalwart implements it (1.2): the server builds and
     * queues the report from the MDN object, and applies `onSuccessUpdateEmail`
     * to the acknowledged message as a follow-up Email/set — the client cannot
     * omit the `$mdnsent` patch, or the request is refused. The mock updates
     * the keyword and announces Email itself so a reader sees the same state.
     */
    const accountId = String(a.accountId ?? ACCOUNT);
    const identity = identitiesFor(accountId).find((x) => x.id === a.identityId);
    if (!identity)
      throw new MethodError("invalidArguments", "Missing or invalid identityId.");
    const send = (a.send as Obj) ?? {};
    const updates = (a.onSuccessUpdateEmail as Obj) ?? {};
    for (const cid of Object.keys(send)) {
      const patch = updates[`#${cid}`] as Obj | undefined;
      const pointer = patch?.["keywords/$mdnsent"] === true;
      const nested = ((patch?.keywords as Obj | undefined)?.$mdnsent as unknown) === true;
      if (!pointer && !nested)
        throw new MethodError(
          "invalidArguments",
          `onSuccessUpdateEmail must set the $mdnsent keyword for ${cid}.`,
        );
    }
    const sent: Obj = {};
    const notSent: Obj = {};
    const updatedEmails: string[] = [];
    for (const [cid, raw] of Object.entries(send)) {
      const mdn = raw as Obj;
      const emailId = mdn.forEmailId as string | undefined;
      const e = emailsFor(accountId).find((x) => x.id === emailId);
      if (!e) {
        notSent[cid] = { type: "notFound", description: "Email not found." };
        continue;
      }
      if ((e.keywords as Obj | undefined)?.$mdnsent) {
        notSent[cid] = {
          type: "mdnAlreadySent",
          description: "The $mdnsent keyword is already set.",
        };
        continue;
      }
      const contentType = String(
        e["header:Content-Type:asRaw"] ?? e["header:Content-Type:asText"] ?? "",
      ).toLowerCase();
      if (contentType.includes("multipart/report")) {
        notSent[cid] = {
          type: "forbidden",
          description: "MDNs are not sent in response to reports.",
        };
        continue;
      }
      const requested = e["header:Disposition-Notification-To:asAddresses"];
      if (!Array.isArray(requested) || requested.length === 0) {
        notSent[cid] = {
          type: "notFound",
          description: "Email has no Disposition-Notification-To header.",
        };
        continue;
      }
      const disposition = mdn.disposition as Obj | undefined;
      const validDisposition =
        (disposition?.actionMode === "manual-action" ||
          disposition?.actionMode === "automatic-action") &&
        (disposition?.sendingMode === "mdn-sent-manually" ||
          disposition?.sendingMode === "mdn-sent-automatically") &&
        ["deleted", "dispatched", "displayed", "processed"].includes(
          String(disposition?.type ?? ""),
        );
      if (!validDisposition) {
        notSent[cid] = {
          type: "invalidProperties",
          properties: ["disposition"],
          description: "A valid disposition is required.",
        };
        continue;
      }
      const patch = (updates[`#${cid}`] ?? updates[String(emailId)] ?? {}) as Obj;
      applyPatch(e, patch);
      updatedEmails.push(String(emailId));
      const mid = Array.isArray(e.messageId) ? (e.messageId[0] as string | undefined) : undefined;
      sent[cid] = {
        finalRecipient: `rfc822; ${String(identity.email)}`,
        ...(mid ? { originalMessageId: mid.replace(/^<|>$/g, "") } : {}),
      };
    }
    if (updatedEmails.length) {
      bumpState(accountId, "Email");
      emailChanges.record(
        accountId,
        { updated: updatedEmails },
        stateOf(accountId, "Email"),
      );
      broadcast(["Email", "Mailbox", "Thread"], accountId);
    }
    return {
      accountId,
      ...(Object.keys(sent).length ? { sent } : {}),
      ...(Object.keys(notSent).length ? { notSent } : {}),
    };
  },
  "MDN/parse": (a) => {
    const accountId = String(a.accountId ?? ACCOUNT);
    const parsed: Obj = {};
    const notParsable: string[] = [];
    const notFound: string[] = [];
    for (const rawId of (a.blobIds as string[]) ?? []) {
      const b = blobOf(accountId, rawId);
      if (!b) {
        notFound.push(rawId);
        continue;
      }
      const raw = b.data.toString();
      if (!/report-type\s*=\s*disposition-notification/i.test(raw)) {
        notParsable.push(rawId);
        continue;
      }
      const text = raw.replace(/\r\n/g, "\n");
      const field = (name: string) =>
        new RegExp(`^${name}:\\s*(.+)$`, "mi").exec(text)?.[1]?.trim() ?? null;
      const d = /Disposition:\s*([^/\s]+)\/([^;\s]+);\s*(\S+)/i.exec(text);
      parsed[rawId] = {
        subject: field("Subject"),
        textBody: null,
        finalRecipient: field("Final-Recipient"),
        originalMessageId: field("Original-Message-ID"),
        reportingUA: field("Reporting-UA"),
        disposition: d
          ? {
              actionMode: d[1]!.toLowerCase(),
              sendingMode: d[2]!.trim().toLowerCase(),
              type: d[3]!.toLowerCase(),
            }
          : null,
      };
    }
    return {
      accountId,
      ...(Object.keys(parsed).length ? { parsed } : {}),
      ...(notParsable.length ? { notParsable } : {}),
      ...(notFound.length ? { notFound } : {}),
    };
  },
  "VacationResponse/get": (a) => ({
    accountId: String(a.accountId ?? ACCOUNT),
    state: stateOf(accountOf(a), "VacationResponse"),
    list: [vacation],
    notFound: [],
  }),
  "VacationResponse/set": (a) => {
    checkIfInState(a, "VacationResponse");
    const p = (a.update as Obj)?.singleton as Obj | undefined;
    if (p) vacation = { ...vacation, ...p };
    return setResp(accountOf(a), "VacationResponse", {
      ...(p ? { updated: { singleton: null } } : {}),
    });
  },
  "Quota/get": (a) => {
    /*
     * Stalwart answers one octets quota per account, scope `account`: `used` is
     * the account's whole disk usage and `types` names the data it covers — mail
     * and files among them (live shape: `crates/jmap/src/quota/get.rs`). The
     * numbers differ between the reader's own account and a group's, so a bar
     * that follows the account on screen is visible here.
     */
    const group = a.accountId === GROUP_ACCOUNT || a.accountId === GROUP2_ACCOUNT;
    return {
      accountId: a.accountId,
      state: "1",
      list: [
        {
          id: "q1",
          resourceType: "octets",
          used: group ? 1342177280 : 734003200,
          hardLimit: group ? 3221225472 : 2147483648,
          scope: "account",
          name: "Storage",
          types: ["Email", "SieveScript", "FileNode", "CalendarEvent", "ContactCard"],
        },
      ],
      notFound: [],
    };
  },
  "x:MailRule/get": (a) => {
    const accountId = accountOf(a);
    const list = mailRulesFor(accountId);
    const ids = a.ids as string[] | null | undefined;
    const found = ids
      ? (ids.map((id) => list.find((x) => x.id === id)).filter(Boolean) as Obj[])
      : [...list].sort(
          (x, y) => Number(x.position) - Number(y.position) || String(x.id).localeCompare(String(y.id)),
        );
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountId, "x:MailRule"),
      list: found.map((x) => pick(x, a.properties as string[] | null)),
      notFound: ids ? ids.filter((id) => !list.some((x) => x.id === id)) : [],
    };
  },
  "x:MailRule/set": (a) => {
    const accountId = accountOf(a);
    const list = mailRulesFor(accountId);
    checkIfInState(a, "x:MailRule");
    const created: Obj = {};
    const updated: Obj = {};
    const destroyed: string[] = [];
    const notCreated: Obj = {};
    const notUpdated: Obj = {};
    const notDestroyed: Obj = {};
    for (const [cid, raw] of Object.entries((a.create as Obj) ?? {})) {
      const o = raw as Obj;
      const id = `mr${mailRuleSeq++}`;
      const rule: Obj = {
        id,
        name: String(o.name ?? "").trim(),
        isEnabled: o.isEnabled === undefined ? true : Boolean(o.isEnabled),
        position:
          o.position === undefined
            ? list.reduce((max, x) => Math.max(max, Number(x.position ?? 0) + 1), 0)
            : Number(o.position),
        conditions: (o.conditions as Obj | undefined) ?? {
          matchAll: [],
          matchAny: [],
          matchNone: [],
        },
        actions: (o.actions as Obj | undefined) ?? {},
      };
      const problem = mailRuleValidationError(rule);
      if (problem) {
        notCreated[cid] = { type: "invalidProperties", description: problem };
        continue;
      }
      list.push(rule);
      created[cid] = { ...rule, id };
    }
    for (const [id, raw] of Object.entries((a.update as Obj) ?? {})) {
      const at = list.findIndex((x) => x.id === id);
      if (at < 0) {
        notUpdated[id] = { type: "notFound" };
        continue;
      }
      const patch = raw as Obj;
      const candidate = JSON.parse(JSON.stringify(list[at])) as Obj;
      applyPatch(candidate, patch);
      if (patch.name !== undefined) candidate.name = String(candidate.name).trim();
      const problem = mailRuleValidationError(candidate);
      if (problem) {
        notUpdated[id] = { type: "invalidProperties", description: problem };
        continue;
      }
      list[at] = candidate;
      updated[id] = null;
    }
    for (const id of (a.destroy as string[]) ?? []) {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) {
        notDestroyed[id] = { type: "notFound" };
        continue;
      }
      list.splice(i, 1);
      destroyed.push(id);
    }
    return setResp(accountId, "x:MailRule", {
      created,
      updated,
      destroyed,
      ...(Object.keys(notCreated).length ? { notCreated } : {}),
      ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
      ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
    });
  },
  "x:MailRule/query": (a) => {
    const accountId = accountOf(a);
    const list = [...mailRulesFor(accountId)].sort((x, y) => {
      const sort = (a.sort as Obj[] | undefined)?.[0];
      if (sort && sort.property === "position")
        return Number(x.position) - Number(y.position);
      return String(x.id).localeCompare(String(y.id));
    });
    const { position: pos, limit } = queryPaging(a);
    const page = limit ?? 50;
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      queryState: stateOf(accountId, "x:MailRule"),
      canCalculateChanges: false,
      position: pos,
      ids: list.slice(pos, pos + page).map((x) => x.id),
      ...(a.calculateTotal ? { total: list.length } : {}),
      limit: page,
    };
  },
  ...senderListHandlers("BlockedSender", blockedSendersFor, "bs"),
  ...senderListHandlers("SafeSender", safeSendersFor, "ss"),
  "SieveScript/get": genericGet(sieveScripts, "SieveScript"),
  "SieveScript/set": (a) => {
    const r = genericSet(
      sieveScripts,
      "sv",
      (o) => Object.assign(o, { isActive: false, ...o }),
      "SieveScript",
    )(a);
    const act = a.onSuccessActivateScript as string | undefined;
    if (act) {
      const id = act.startsWith("#")
        ? ((r.created as Obj)[act.slice(1)] as Obj)?.id
        : act;
      for (const s of sieveScripts) s.isActive = s.id === id;
    }
    if (a.onSuccessDeactivateScript) for (const s of sieveScripts) s.isActive = false;
    return r;
  },
  /*
   * Content is not compiled for real — no Sieve parser lives here — but a
   * validator that answers `error: null` whatever it is handed makes the
   * client's whole save-a-checked-script path permanently green: a surface that
   * trusts the server's verdict and does not parse Sieve itself ships a broken
   * script with a tick beside it. The one check this mock can make it does, and
   * it is the same one `x:SieveSystemScript/set` refuses on.
   */
  "SieveScript/validate": (a) => {
    const contents = a.blobId
      ? (blobOf(accountOf(a), a.blobId as string)?.data.toString() ?? "")
      : "";
    const bad = badSieveContents(contents);
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      error: bad ? { type: "invalidScript", description: bad } : null,
    };
  },
  /**
   * `x:SieveSystemScript` (ADR 0006): a global registry object, so unlike
   * every other `x:` handler here it does not read `who` at all — one list
   * for the whole mock installation. Content is not compiled for real; a
   * brace-balance check stands in for it, enough to exercise "a bad script
   * is refused with a structured error" without a Sieve compiler in the
   * mock. Stalwart's own `sysSieveSystemScript*` permission split (ADR
   * 0006, "Authorization") is not modelled — `requireAdmin` alone gates the
   * route this reaches.
   */
  "x:SieveSystemScript/get": genericGet(systemSieveScripts, "x:SieveSystemScript"),
  "x:SieveSystemScript/set": (a) => {
    checkIfInState(a, "x:SieveSystemScript");
    const activeNameClash = (name: string, selfId: string | null): boolean =>
      systemSieveScripts.some(
        (s) =>
          s.id !== selfId &&
          s.isActive &&
          String(s.name).toLowerCase() === name.toLowerCase(),
      );

    const created: Obj = {};
    const notCreated: Obj = {};
    for (const [cid, obj] of Object.entries((a.create as Obj) ?? {})) {
      const o = obj as Obj;
      const name = String(o.name ?? "").trim();
      const isActive = Boolean(o.isActive);
      const problem =
        (!name && "A script needs a name.") ||
        badSieveContents(o.contents) ||
        (isActive && activeNameClash(name, null)
          ? `Another active system Sieve script is already named ${JSON.stringify(name)}, script names are case insensitive.`
          : null);
      if (problem) {
        notCreated[cid] = new SetError("invalidProperties", problem, [
          "contents",
        ]).toJSON();
        continue;
      }
      const id = `ss${randomUUID().slice(0, 6)}`;
      systemSieveScripts.push({
        id,
        name,
        description: typeof o.description === "string" ? o.description : null,
        isActive,
        contents: o.contents,
      });
      created[cid] = { id };
    }

    const updated: Obj = {};
    const notUpdated: Obj = {};
    for (const [id, patch] of Object.entries((a.update as Obj) ?? {})) {
      const s = systemSieveScripts.find((x) => x.id === id);
      if (!s) {
        notUpdated[id] = new SetError(
          "notFound",
          "That system Sieve script no longer exists.",
        ).toJSON();
        continue;
      }
      const p = patch as Obj;
      const name = p.name !== undefined ? String(p.name).trim() : String(s.name);
      const contents = p.contents !== undefined ? p.contents : s.contents;
      const isActive =
        p.isActive !== undefined ? Boolean(p.isActive) : Boolean(s.isActive);
      const problem =
        (!name && "A script needs a name.") ||
        badSieveContents(contents) ||
        (isActive && activeNameClash(name, id)
          ? `Another active system Sieve script is already named ${JSON.stringify(name)}, script names are case insensitive.`
          : null);
      if (problem) {
        notUpdated[id] = new SetError("invalidProperties", problem, [
          "contents",
        ]).toJSON();
        continue;
      }
      Object.assign(s, {
        name,
        contents,
        isActive,
        description: p.description !== undefined ? p.description : s.description,
      });
      updated[id] = null;
    }

    const destroyed: string[] = [];
    for (const id of (a.destroy as string[]) ?? []) {
      const i = systemSieveScripts.findIndex((x) => x.id === id);
      if (i >= 0) {
        systemSieveScripts.splice(i, 1);
        destroyed.push(id);
      }
    }

    return setResp(accountOf(a), "x:SieveSystemScript", {
      created,
      updated,
      destroyed,
      ...(Object.keys(notCreated).length ? { notCreated } : {}),
      ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
    });
  },
  "Calendar/get": (a) => genericGet(calendarsFor(a.accountId), "Calendar")(a),
  /*
   * `isSubscribed` is deliberately not among the defaults a new calendar is
   * filled with. Stalwart leaves a calendar the client creates unsubscribed
   * unless the create says otherwise — a mock that set the flag for it would
   * let a client that never sends it look correct everywhere except a real
   * server. The client's own create path says `isSubscribed: true`.
   */
  "Calendar/set": (a) =>
    genericSet(
      calendarsFor(a.accountId),
      "c",
      (o) =>
        Object.assign(o, {
          color: "#0f766e",
          isVisible: true,
          isDefault: false,
          includeInAvailability: "all",
          timeZone: null,
          shareWith: null,
          myRights: rightsCal(),
          description: null,
          sortOrder: 0,
          ...o,
        }),
      "Calendar",
    )(a),
  /*
   * With `expandRecurrences` every id that comes back is synthetic — a one-off
   * included, which is what a live 0.16.19 does and what makes `baseEventId`
   * useless as a test for a series. Without it (the `findByUid` path) the
   * stored ids come back untouched, because callers hand those straight to a
   * destroy and mean the whole event.
   */
  "CalendarEvent/query": (a) => {
    const list = eventsFor(a.accountId);
    const filter = (a.filter as Obj) ?? {};
    const startOf = (e: Obj) => new Date(String(e.utcStart ?? e.start ?? 0)).getTime();
    const sort = Array.isArray(a.sort) ? ((a.sort as Obj[])[0] ?? null) : null;
    const ascending = sort ? sort.isAscending !== false : true;
    const limit = typeof a.limit === "number" ? a.limit : undefined;
    const matching = list.filter(
      (e) =>
        (!filter.uid || e.uid === filter.uid) &&
        (!filter.inCalendar ||
          Boolean((e.calendarIds as Obj | undefined)?.[filter.inCalendar as string])) &&
        // The search bar's text: whole words, in any case, of the title, the
        // description or a location -- the rule a live server applies.
        (!filter.text || eventMatchesText(e, String(filter.text))),
    );
    const ordered =
      sort?.property === "start"
        ? [...matching].sort((x, y) => (startOf(x) - startOf(y)) * (ascending ? 1 : -1))
        : matching;
    if (!a.expandRecurrences) {
      const ids = ordered.map((e) => e.id as string);
      return {
        accountId: a.accountId ?? ACCOUNT,
        queryState: "1",
        canCalculateChanges: false,
        position: 0,
        ids: limit === undefined ? ids : ids.slice(0, limit),
        ...(a.calculateTotal ? { total: matching.length } : {}),
      };
    }
    const from = filter.after
      ? new Date(filter.after as string)
      : new Date(-8640000000000);
    const to = filter.before
      ? new Date(filter.before as string)
      : new Date(8640000000000);
    const occurrences = ordered.flatMap((e) =>
      expandOccurrences(e, from, to).map((occ) => ({
        id: syntheticId(e.id as string, occ.recurrenceId),
        at: new Date(occ.recurrenceId).getTime(),
      })),
    );
    const sorted =
      sort?.property === "start"
        ? occurrences.sort((x, y) => (x.at - y.at) * (ascending ? 1 : -1))
        : occurrences;
    const ids = sorted.map((one) => one.id);
    return {
      accountId: a.accountId ?? ACCOUNT,
      queryState: "1",
      canCalculateChanges: false,
      position: 0,
      ids: limit === undefined ? ids : ids.slice(0, limit),
      ...(a.calculateTotal ? { total: ids.length } : {}),
    };
  },
  "CalendarEvent/get": (a) => {
    /*
     * The pair is refused outright by a 1.0 server: `recurrenceOverrides` is
     * read from the series and `utcStart`/`utcEnd` from one expansion of it, and
     * one read may not ask for both (`calendar_event/get.rs`, v1.0.0; a live
     * 1.0 answered `invalidArguments` and took every calendar window with it).
     */
    const named = (a.properties as string[] | undefined) ?? [];
    if (
      named.includes("recurrenceOverrides") &&
      (named.includes("utcStart") || named.includes("utcEnd"))
    )
      throw new MethodError(
        "invalidArguments",
        "recurrenceOverrides cannot be requested together with utcStart or utcEnd",
      );
    const list = eventsFor(a.accountId);
    const ids = a.ids as string[] | null | undefined;
    const properties = a.properties as string[] | null | undefined;
    // With no ids every event comes back under its stored id, none synthetic.
    if (!ids)
      return {
        accountId: String(a.accountId ?? ACCOUNT),
        state: stateOf(accountOf(a), "CalendarEvent"),
        list: list.map((x) => eventGetView(x, false, properties)),
        notFound: [],
      };
    const found: Obj[] = [];
    const notFound: string[] = [];
    for (const id of ids) {
      const resolved = resolveEvent(list, id);
      if (!resolved) {
        notFound.push(id);
        continue;
      }
      found.push(
        resolved.occ
          ? eventGetView(occurrenceView(resolved.base, resolved.occ), true, properties)
          : eventGetView(resolved.base, false, properties),
      );
    }
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      state: stateOf(accountOf(a), "CalendarEvent"),
      list: found,
      notFound,
    };
  },
  // Stalwart 0.16 rejects the RFC 8984 array outright and silently discards
  // participants addressed the RFC 8984 way. The mock did neither, which is how
  // #26 and #30 reached a live server unnoticed — so it now does both.
  "CalendarEvent/set": (a) => calendarEventSet(a),
  /*
   * The calendar's change log (ADR 0038): the agent's reading asks what moved in
   * an account's events, exactly as it asks about mail and Files, and a calendar
   * `watch` wakes a rule from it. The same paging and the same refusal as the
   * other two logs, because it is the same JMAP shape.
   */
  "CalendarEvent/changes": (a) => {
    const accountId = String(a.accountId ?? ACCOUNT);
    const relevant = calendarChanges.since(accountId, a.sinceState);
    if (!relevant) throw cannotCalculateChanges("CalendarEvent");
    return pageChanges(accountId, "CalendarEvent", relevant, a.sinceState, a.maxChanges);
  },
  "CalendarEvent/parse": (a) => calendarEventParse(a),
  "ParticipantIdentity/get": genericGet(participantIdentities, "ParticipantIdentity"),
  // Principal/query honours the type filter: Stalwart 0.16.21 maps
  // PrincipalFilter::Type Individual -> user accounts and Group -> groups
  // (crates/jmap/src/principal/query.rs; checked on source 2026-09-07,
  // re-verify against a live server with a dated comment per repo
  // convention). Other filters are ignored here — nothing in Gilbert sends
  // them yet. Directory queries are gated the way the real server gates them:
  // see `directoryGate` and the refusal in the request handler below.
  //
  // It honours `position` and `limit` the way a 0.16 query method does, and
  // answers `total` when `calculateTotal` asks for it (the JMAP query shape
  // Stalwart implements; confirmed live on 0.16.23, 2026-09-24 — the total and
  // the page offsets are the ones modelled here and a `limit` above the ceiling
  // is served rather than refused; see `scripts/probe-directory-paging.mjs` and
  // `src/mock/directory-paging.test.ts`).
  "Principal/query": (a) => {
    // A real 0.16 server wants the filter as a single object and refuses an
    // array with notRequest (verified live 2026-09-07); the mock accepts the
    // object form, matching on type, email or name.
    const f = a.filter as { type?: unknown; email?: unknown; name?: unknown } | undefined;
    const type = typeof f?.type === "string" ? f.type : null;
    const email = typeof f?.email === "string" ? f.email.toLowerCase() : null;
    const name = typeof f?.name === "string" ? f.name.toLowerCase() : null;
    const list = principals.filter((p) => {
      const pType = p.type as string | undefined;
      const pEmail = (p.email as string | undefined)?.toLowerCase() ?? "";
      const pName = (p.name as string | undefined)?.toLowerCase() ?? "";
      if (type && pType !== type) return false;
      if (email && pEmail !== email) return false;
      if (name && pName !== name && pEmail !== name) return false;
      return true;
    });
    const total = list.length;
    // `position` is where the page starts within the whole result, counting
    // back from the end when negative; `limit` is how many ids come back.
    // A caller that names no limit — absent, null or negative — gets the rest
    // of the list, which is also what a caller that names none got before
    // paging existed. Whether a real server refuses the negative forms with
    // invalidArguments instead is part of the live probe above.
    const asked =
      typeof a.position === "number" && Number.isFinite(a.position)
        ? Math.trunc(a.position)
        : 0;
    const start = asked < 0 ? Math.max(0, total + asked) : Math.min(asked, total);
    const askedLimit =
      typeof a.limit === "number" && Number.isFinite(a.limit) && a.limit > 0
        ? Math.trunc(a.limit)
        : total - start;
    const page = list.slice(start, start + askedLimit);
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      queryState: "1",
      canCalculateChanges: false,
      position: start,
      ids: page.map((p) => p.id),
      // `total` is the population the query matched, answered only when the
      // caller asks for it: it is the number a paging reader uses to know
      // which page was the last one.
      ...(a.calculateTotal ? { total } : {}),
    };
  },
  "Principal/get": genericGet(principals, "Principal"),
  // One busy block a day across whatever range was asked for: a single block
  // on the first day leaves a bar covering several days looking as though
  // everyone were free for all but the first of them.
  "Principal/getAvailability": (a) => {
    const from = new Date(String(a.utcStart));
    const to = new Date(String(a.utcEnd));
    const list: Obj[] = [];
    for (
      let day = new Date(from);
      day < to && list.length < 31;
      day.setUTCDate(day.getUTCDate() + 1)
    ) {
      const date = day.toISOString().slice(0, 11);
      list.push({
        utcStart: `${date}13:00:00Z`,
        utcEnd: `${date}14:30:00Z`,
        busyStatus: "confirmed",
        event: null,
      });
    }
    return { accountId: ACCOUNT, list };
  },
  "AddressBook/get": (a) => genericGet(booksFor(a.accountId), "AddressBook")(a),
  "AddressBook/set": (a) => {
    /* Stalwart refuses `isSubscribed` on a book shared read-only -- "You are
       not allowed to modify this address book", confirmed live on 0.16.19
       (2026-08-27) from the account holding the share -- while it accepts the
       identical write on a writable book and on calendars. Whether the book
       the update names can be written is the test, not which account it lives
       in: a group's own writable book accepts, a colleague's read-only one
       refuses, and a mock that got this wrong would agree with a belief that
       shipped. Calendars accept the same write; the difference is the
       server's, not ours. */
    checkIfInState(a, "AddressBook");
    if (a.update) {
      const readonly = Object.keys(a.update as Obj).some((id) => {
        const book = booksFor(a.accountId).find((b) => b.id === id);
        return book && !(book.myRights as Obj).mayWrite;
      });
      if (readonly) {
        const notUpdated: Obj = {};
        for (const id of Object.keys(a.update as Obj))
          notUpdated[id] = {
            type: "forbidden",
            description: "You are not allowed to modify this address book.",
          };
        return {
          accountId: a.accountId,
          oldState: stateOf(accountOf(a), "AddressBook"),
          newState: stateOf(accountOf(a), "AddressBook"),
          updated: null,
          notUpdated,
        };
      }
    }
    return genericSet(
      booksFor(a.accountId),
      "ab",
      (o) =>
        Object.assign(o, {
          description: null,
          sortOrder: 0,
          isDefault: false,
          isSubscribed: true,
          shareWith: {},
          myRights: abRights(),
          ...o,
        }),
      "AddressBook",
    )(a);
  },
  /*
   * Filtered and paged, like `Email/query` beside it. Answering every card id
   * whatever was asked made the client's own `limit` a fiction: paging was
   * never exercised here, and a caller filtering by `inAddressBook` — which is
   * how the store lists one book — silently received every book's cards. Both
   * are places where a client bug passes in dev and fails on a real server,
   * which is the one thing this mock exists to prevent.
   */
  "ContactCard/query": (a) => {
    const filter = a.filter as Obj | undefined;
    const { position, limit } = queryPaging(a);
    const list = cardsFor(a.accountId).filter((card) => {
      if (!filter) return true;
      if (
        filter.inAddressBook &&
        !(card.addressBookIds as Obj)[filter.inAddressBook as string]
      )
        return false;
      if (filter.text) {
        const hay =
          `${JSON.stringify(card.name)} ${JSON.stringify(card.emails)} ${JSON.stringify(card.organizations)}`.toLowerCase();
        if (!hay.includes(String(filter.text).toLowerCase())) return false;
      }
      return true;
    });
    const page =
      limit === null ? list.slice(position) : list.slice(position, position + limit);
    return {
      accountId: a.accountId ?? ACCOUNT,
      queryState: "1",
      canCalculateChanges: false,
      position,
      ids: page.map((c) => c.id),
      ...(a.calculateTotal ? { total: list.length } : {}),
    };
  },
  // An empty `properties` list returns `id` alone, which `pick` already does.
  // 0.16.22 made Stalwart agree; through 0.16.21 it returned every property.
  "ContactCard/get": (a) => genericGet(cardsFor(a.accountId), "ContactCard")(a),
  "ContactCard/set": (a) => {
    checkIfInState(a, "ContactCard");
    /*
     * A `blobId` inside `media` is refused, and takes the whole call down with
     * it -- "blobIds in media is not supported", `invalidProperties` on `media`
     * (0.16.22, checked live on 2026-09-16). RFC 9610 lets a JMAP client put one
     * there and this mock took anything, which is how a photo upload that never
     * worked against a real server shipped. The `uri` form is the one that is
     * accepted, and this mock takes it unchanged.
     */
    const refusesBlobMedia = (o: unknown): boolean =>
      Object.values(((o as Obj)?.media as Record<string, Obj> | null) ?? {}).some(
        (m) => m && "blobId" in m,
      );
    const mediaRefusal = {
      type: "invalidProperties",
      properties: ["media"],
      description: "blobIds in media is not supported.",
    };
    const create = { ...((a.create as Obj | undefined) ?? {}) };
    const update = { ...((a.update as Obj | undefined) ?? {}) };
    const notCreated: Obj = {};
    const notUpdated: Obj = {};
    for (const [k, v] of Object.entries(create)) {
      if (!refusesBlobMedia(v)) continue;
      notCreated[k] = mediaRefusal;
      delete create[k];
    }
    for (const [k, v] of Object.entries(update)) {
      if (!refusesBlobMedia(v)) continue;
      notUpdated[k] = mediaRefusal;
      delete update[k];
    }
    const gated = {
      ...a,
      ...(a.create ? { create } : {}),
      ...(a.update ? { update } : {}),
    };
    const list = cardsFor(a.accountId);
    if (a.accountId === SHARED_ACCOUNT) {
      /* Grace's books are read-only shares, so nothing in them may be written
         -- created, updated or destroyed. A member of a *group* writes to the
         group's own books (GROUP_ACCOUNT), whose rights say mayWrite. */
      const refuse = (_k: string) => ({
        type: "forbidden",
        description: "You are not allowed to modify this address book.",
      });
      const created = gated.create ? {} : undefined;
      const updated = gated.update ? {} : undefined;
      const destroyed = (a.destroy as string[] | undefined) ? [] : undefined;
      return {
        accountId: a.accountId,
        oldState: stateOf(accountOf(a), "ContactCard"),
        newState: stateOf(accountOf(a), "ContactCard"),
        ...(created
          ? {
              created,
              notCreated: Object.fromEntries(
                Object.keys(gated.create as Obj).map((k) => [k, refuse(k)]),
              ),
            }
          : {}),
        ...(updated
          ? {
              updated,
              notUpdated: Object.fromEntries(
                Object.keys(gated.update as Obj).map((k) => [k, refuse(k)]),
              ),
            }
          : {}),
        ...(destroyed
          ? {
              destroyed,
              notDestroyed: Object.fromEntries(
                (a.destroy as string[]).map((id) => [id, refuse(id)]),
              ),
            }
          : {}),
      };
    }
    const r = genericSet(list, "cc", undefined, "ContactCard")(gated);
    /* The media refusals join whatever the set itself answered, rather than
       replacing it: one bad card must not hide the fate of the others. */
    if (Object.keys(notCreated).length)
      r.notCreated = { ...((r.notCreated as Obj) ?? {}), ...notCreated };
    if (Object.keys(notUpdated).length)
      r.notUpdated = { ...((r.notUpdated as Obj) ?? {}), ...notUpdated };
    /*
     * Recorded after the set, so the entry carries the state the write left
     * behind: a client that read the old state and asks again is told about
     * this write rather than about the one before it. And broadcast, the way a
     * real server announces a ContactCard change -- a pushed change is what the
     * client reconciles from, and a mock that stayed quiet would leave that
     * path unexercised.
     */
    const createdIds = Object.values(
      (r.created ?? {}) as Record<string, { id: string }>,
    ).map((x) => x.id);
    const updatedIds = Object.keys((r.updated ?? {}) as Obj);
    const destroyedIds = (r.destroyed ?? []) as string[];
    if (createdIds.length || updatedIds.length || destroyedIds.length) {
      const account = String(a.accountId ?? ACCOUNT);
      contactCardChanges.record(
        account,
        { created: createdIds, updated: updatedIds, destroyed: destroyedIds },
        stateOf(account, "ContactCard"),
      );
      broadcast(["ContactCard"], account);
    }
    return r;
  },
  "ContactCard/changes": (a) => {
    /*
     * Answered from the change log, the way `Email/changes` and
     * `FileNode/changes` are: a client reconciles by asking what happened since
     * the state it read at, and an empty answer whatever happened would never
     * exercise that path. `hasMoreChanges` is false because the log answers its
     * whole window in one go, and a caller behind that window is refused (see
     * `changeLog`).
     */
    const accountId = String(a.accountId ?? ACCOUNT);
    const relevant = contactCardChanges.since(accountId, a.sinceState);
    if (!relevant) throw cannotCalculateChanges("ContactCard");
    const pick = (k: "created" | "updated" | "destroyed") => [
      ...new Set(relevant.flatMap((c) => c[k])),
    ];
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      oldState: String(a.sinceState ?? "1"),
      newState: stateOf(accountId, "ContactCard"),
      hasMoreChanges: false,
      created: pick("created"),
      updated: pick("updated"),
      destroyed: pick("destroyed"),
    };
  },
  "ContactCard/parse": (a) => {
    const parsed: Obj = {};
    for (const b of a.blobIds as string[]) {
      const t = blobOf(accountOf(a), b)?.data.toString() ?? "";
      const fn = /^FN:(.*)$/m.exec(t)?.[1]?.trim() ?? "Imported";
      const em = /^EMAIL[^:]*:(.*)$/m.exec(t)?.[1]?.trim();
      parsed[b] = [
        {
          "@type": "Card",
          version: "1.0",
          uid: randomUUID(),
          kind: "individual",
          name: { full: fn },
          emails: em ? { e1: { address: em } } : undefined,
        },
      ];
    }
    return { accountId: ACCOUNT, parsed, notParsable: [] };
  },
  [FILENODE_QUERY]: (a) => {
    const f = (a.filter as Obj) ?? {};
    const fileNodes = nodesFor(a.accountId);
    // `nodeType` is a filter 0.16.19 really applies -- checked live on
    // 2026-08-27, where it returned the two directories out of seven nodes. The
    // mock ignoring it was worse than not having it: the sidebar tree asks for
    // directories and was handed files, which it then drew as folders.
    const list = fileNodes.filter((n) => {
      if (
        f.isTopLevel ? n.parentId != null : f.parentId ? n.parentId !== f.parentId : false
      )
        return false;
      // 1.0 keeps the filter's key and changes its values, and matches them
      // case-sensitively: `Directory` on the wire is `directory` in this store,
      // and a lower-case `directory` matches nothing at all.
      if (f.nodeType != null && n.nodeType !== fileNodeLocalKind(f.nodeType))
        return false;
      return true;
    });
    // Position/limit paging, the way a real JMAP server answers it: the ids
    // come in the server's own order (here, insertion order = creation
    // order), and the page never runs past the list. `total` -- the population
    // the filter matched -- is answered only when `calculateTotal` asks for it.
    // The chat transcript pages backwards from the end through this (older
    // messages on scroll-up, ADR 0004).
    const total = list.length;
    const { position, limit } = queryPaging(a);
    const ids = list.map((n) => n.id);
    const paged = limit == null ? ids : ids.slice(position, position + limit);
    return {
      accountId: String(a.accountId ?? ACCOUNT),
      queryState: "1",
      canCalculateChanges: false,
      position,
      ids: paged,
      ...(a.calculateTotal ? { total } : {}),
    };
  },
  [FILENODE_GET]: (a) => {
    /*
     * The mock is a Stalwart 1.0 server: its FileNodes leave with `@type`
     * (`File`/`Directory`/`SymLink`) and `mediaType`, and the properties a
     * caller asks for are the wire's names. Its own store keeps the tree's
     * lower-case words, so the request is translated down and the answer back
     * up — the same pair the real clients apply in the other direction
     * (`server/src/shared/filenode.ts`).
     */
    const request: Obj = { ...a };
    // `MOCK_FILENODE_V0` answers as 0.16 did — `nodeType` and `type`, and an
    // unknown property (such as `@type`) simply absent — which is the shape
    // sign-in must refuse.
    if (FILE_NODE_V0) return genericGet(nodesFor(a.accountId), "FileNode")(request);
    if (Array.isArray(request.properties))
      request.properties = (request.properties as string[]).map((one) =>
        one === "@type" ? "nodeType" : one === "mediaType" ? "type" : one,
      );
    const answer = genericGet(nodesFor(a.accountId), "FileNode")(request);
    return {
      ...answer,
      /*
       * 1.0 answers `myRights` on directories only: a file's rights are its
       * container's, so the property is absent on a file rather than copied
       * onto it (`jmap/src/file/get.rs`, v1.0.0). The client reads it through
       * `nodeRights`, and a mock that copied it onto every node would hide a
       * gate that had started trusting a property the server never sends.
       */
      list: answer.list.map((node) => {
        const wired = wireFileNode(node);
        if (wired["@type"] !== "Directory") delete wired.myRights;
        return wired;
      }),
    };
  },
  [FILENODE_CHANGES]: (a) => {
    // FileNode/changes on a real 0.16 server works from a `sinceState` and
    // reports what changed (verified live 2026-09-07, see the Stalwart skill);
    // the mock answers the same way from its own change log. The log holds
    // creates, updates and destroys and all three are answered here: chat is
    // append-only (ADR 0004), but the documents an account rewrites in place
    // and removes again carry both, and a watcher told about creates alone
    // would never see either.
    //
    // `maxChanges` pages the window (`pageChanges`), and a caller behind the
    // window the log still holds is refused (see `changeLog`) rather than
    // answered with a page of it.
    const accountId = String(a.accountId ?? ACCOUNT);
    const relevant = fileNodeChanges.since(accountId, a.sinceState);
    if (!relevant) throw cannotCalculateChanges("FileNode");
    return pageChanges(accountId, "FileNode", relevant, a.sinceState, a.maxChanges);
  },
  [FILENODE_SET]: (a, who) => {
    /*
     * The compare-and-set a test asked this server to lose (`casLoses`):
     * somebody else's write lands first, so the caller's `ifInState` is stale
     * and the whole call is refused, exactly as a folder that moved refuses it.
     */
    if (
      casLoses.count > 0 &&
      a.ifInState != null &&
      who.username === casLoses.forAddress
    ) {
      casLoses.count -= 1;
      bumpState(accountOf(a), "FileNode");
    }
    const family = nodesFor(a.accountId);
    /*
     * What the account already holds, before this call touches it.
     *
     * The collision check needs the difference between a name a committed node
     * carries and one taken by a create earlier in this same request, because
     * the server answers those two differently: the first names the node that
     * has it in `existingId`, the second does not (see below).
     */
    const committed = new Set(family.map((n) => String(n.id)));
    /*
     * A name a sibling already carries, refused the way 0.16 refuses it — on a
     * create and on an update alike. `committed` is what tells a collision with
     * a committed sibling (which carries `existingId`) from one with a twin
     * created earlier in the same request (which does not).
     */
    const refuseSiblingClash = (o: Obj) => {
      const clash = family.find(
        (n) =>
          n.id !== o.id &&
          (n.parentId ?? null) === (o.parentId ?? null) &&
          n.name === o.name,
      );
      if (clash)
        throw new SetError(
          "alreadyExists",
          "The name is already in use.",
          undefined,
          committed.has(String(clash.id)) ? String(clash.id) : undefined,
        );
    };
    const res = genericSet(
      family,
      "f",
      (o) => {
        refuseLocalNodeNames(o);
        // The wire's `@type`/`mediaType` become this store's own words.
        Object.assign(o, localFileNode(o));
        const stamp = new Date(now()).toISOString();
        Object.assign(o, {
          created: stamp,
          modified: stamp,
          changed: stamp,
          myRights: fr(),
          shareWith: {},
          size: o.blobId ? (blobOf(accountOf(a), o.blobId)?.data.length ?? 0) : null,
          type: o.type ?? null,
          blobId: o.blobId ?? null,
          ...o,
        });
        /*
         * A FileNode holds a **whole** blob. An attachment's id is a section of
         * the message's own blob, and a real server keeps only the blob's hash
         * and its whole length (`crates/jmap/src/file/set.rs`, v0.16.23), so a
         * node pointed at a part serves the entire raw message. Reproduced here
         * because the agent's `files.save` reads a part and writes the bytes
         * instead, and a mock that kept the section would let a re-pointing
         * save look correct here and produce an unopenable file on a real
         * server (`attachment-section-blob.test.ts`).
         */
        if (typeof o.blobId === "string") {
          o.blobId = wholeBlobId(o.blobId);
          o.size = blobOf(accountOf(a), o.blobId)?.data.length ?? 0;
        }
        // Without nodeType, a node is a directory precisely when it carries no
        // file properties. Keep it internally so query and get stay consistent.
        if (!o.nodeType)
          o.nodeType = o.blobId || o.size != null || o.type ? "file" : "directory";
        /*
         * A name a sibling already carries, refused the way 0.16 refuses it.
         *
         * `onExists` defaults to `Reject` (`FileNodeSetArguments`,
         * `crates/jmap-proto/src/object/file_node.rs`), and a create whose
         * effective name collides with a node under the same parent answers
         * `alreadyExists` (`find_sibling_collision`, `crates/jmap/src/file/set.rs`,
         * v0.16.21). The comparison is case-sensitive, and it covers files and
         * folders alike — that is the server's default, and
         * `compareCaseInsensitively`, the argument that widens it, is **not**
         * modelled here because nothing in Gilbert sends it. A caller that
         * starts to has to model it first.
         *
         * `existingId` is the id of the node that has the name, and it is
         * **absent** when that node was created earlier in the same request:
         * `tests/src/jmap/files/node.rs` asserts both halves — a collision with
         * a committed sibling carries the id, a collision with its own twin in
         * one batch carries none ("Pending Create collision has no committed
         * existingId"). So a client may not require it, and the one that reads
         * it here falls back to looking the name up. A mock that always handed
         * one over would let a client that trusts the field look correct here
         * and break on a real server.
         *
         * That refusal is not a detail a client may assume away: a folder drop
         * that creates only what is missing depends on it, and so does every
         * writer that replaces a file's content — the id it carries is the node
         * to write the new bytes into (ADR 0011). Without it a second identical
         * create looked like success here and would be refused on a real server.
         *
         * The same check runs on **update** (`onUpdate` below): a real 0.16
         * runs `find_sibling_collision` on the update path too
         * (`crates/jmap/src/file/set.rs`, `'update` branch), so renaming a node
         * onto a name a sibling holds is refused there, and the client's rename
         * surfaces that message.
         */
        refuseSiblingClash(o);
      },
      "FileNode",
      /*
       * A folder that still holds something is refused, unless the call asks
       * for the contents to go with it.
       *
       * `onDestroyRemoveChildren` is what the Files view's own delete sends
       * (`destroy` in `web/src/store/files/slices/folders.ts`), and what a merge deliberately
       * does not: a merge destroys a folder it **emptied**, so a folder that is
       * not empty is not the merge's to destroy, and a real server refusing it
       * gives the reader the honest answer instead of taking a file that landed
       * in there between the scan and the last step.
       *
       * The file and folder distinction is the point of the guard, and so is
       * its absence elsewhere: `x:AccountSettings` and the rest go through this
       * same function with no guard, and a guard applied to every type would
       * refuse a destroy that nothing about the type says is unsafe.
       *
       * Confirmed live on 0.16.23 (2026-09-24): a real server refuses a
       * non-empty folder without the flag, with `nodeHasChildren` and "Cannot
       * delete non-empty folder.", and the folder and its contents stay. What
       * rests on it is the safe direction: a merge that stopped early leaves a
       * folder standing rather than taking a file nobody asked it to.
       */
      (o, a) => {
        if (o.nodeType !== "directory") return undefined;
        if (a.onDestroyRemoveChildren) {
          /*
           * The flag means the folder goes **with** its contents, and on a real
           * server that is what happens: `destroyed` names the ids the request
           * asked for, and the descendants are removed without being listed,
           * which is exactly what the flag exists for. Modelled here because
           * the Files view's own Delete has always sent it, and a mock that
           * spliced out the folder alone left its contents behind holding a
           * `parentId` nothing answers to.
           */
          for (const id of descendantIdsIn(family, String(o.id))) {
            const at = family.findIndex((n) => n.id === id);
            if (at >= 0) family.splice(at, 1);
          }
          return undefined;
        }
        const holds = family.some((n) => (n.parentId ?? null) === o.id);
        return holds
          ? new SetError("nodeHasChildren", "Cannot delete non-empty folder.")
          : undefined;
      },
      /*
       * A rename or a move must not land on a name a sibling holds. The check
       * runs on the node the patch would leave behind, before it is applied, so
       * the name and parent the update asks for are what is compared.
       *
       * The write advances the node's own `changed` and **not** `modified`:
       * that is what 1.0 does, measured live on 2026-10-27, and it is why every
       * reader which orders or remembers by `modified` moved to `changed`
       * (`nodeStamp`, `@gilbert/shared/appFolder`).
       */
      (o, patch) => {
        refuseLocalNodeNames(patch);
        Object.assign(patch, localFileNode(patch));
        refuseSiblingClash({ ...o, ...patch });
        if (typeof patch.blobId === "string") patch.blobId = wholeBlobId(patch.blobId);
        /*
         * 1.0 advances `changed` on an update and leaves `modified` where it was —
         * live-verified 2026-10-27, where a switch written at 13:36 still carried
         * the previous day's `modified`. The mock moved `modified` instead, so
         * every cache keyed on it looked correct here and served a stale document
         * on the real server: an instruction whose save reverted, a switch that
         * needed a restart. Reproducing the split is what lets a test catch it.
         */
        o.changed = new Date(now()).toISOString();
      },
    )(a);
    /* A real server pushes a FileNode StateChange after a set, and the chat
       client acts on it -- `FileNode/changes` runs and the store reconciles
       what came back. Keep the mock announcing sets the way Stalwart does,
       so the re-sync path (and the unread badge driven by it) is exercised
       here rather than only on a live instance. */
    const created = Object.values(
      (res.created ?? {}) as Record<string, { id: string }>,
    ).map((x) => x.id);
    const updated = Object.keys(res.updated ?? {});
    const destroyed = (res.destroyed as string[] | undefined) ?? [];
    if (created.length || updated.length || destroyed.length) {
      /* All three, not just the creates: a document rewritten in place and one
         removed again are both invisible to a client that only ever hears
         about creates. The change is recorded at the state the set left
         (`newState`), which is the token its readers are handed. */
      fileNodeChanges.record(
        String(a.accountId ?? ACCOUNT),
        { created, updated, destroyed },
        String(res.newState),
      );
      broadcast(["FileNode"], (a.accountId as string) ?? ACCOUNT);
    }
    return res;
  },
};

/* ---------- http ---------- */
function unauthorized(res: ServerResponse) {
  res.writeHead(401, {
    "content-type": "application/json",
    "www-authenticate": 'Basic realm="mock"',
  });
  res.end(JSON.stringify({ type: "about:blank", status: 401, title: "Unauthorized" }));
}

interface Identity {
  /** The principal the request acts as (the target under impersonation). */
  username: string;
  /** The principal's own (personal) account id. */
  accountId: string;
  /** Whether the presented secret was an app password of that principal. */
  appPassword: boolean;
}

/** Per-principal credential state; the demo's is the exported `account`. */
const principalState = (username: string) =>
  username === TARGET_USER
    ? targetAccount
    : username === AGENT_ADDRESS
      ? agentAccount
      : account;

function checkOtpFor(state: typeof account, code: string | undefined): boolean {
  if (!state.otpUrl) return true;
  const params = parseOtpauthUrl(state.otpUrl);
  return Boolean(code && params && verifyTotp(params, code));
}

/**
 * Validate a principal's secret; returns the credential kind, or null.
 * `refuseAppPassword` mirrors Stalwart refusing app passwords for
 * impersonation. App passwords skip the second factor, which is exactly what
 * lets a webmail session survive 2FA being switched on.
 */
function validCredential(
  username: string,
  secret: string,
  refuseAppPassword: boolean,
): "password" | "app-password" | null {
  const state = principalState(username);
  if (state.appPasswords.some((a) => a.secret === secret)) {
    return refuseAppPassword ? null : "app-password";
  }
  if (!state.otpUrl) return secret === state.password ? "password" : null;
  const at = secret.lastIndexOf("$");
  if (at < 0) return null;
  return secret.slice(0, at) === state.password &&
    checkOtpFor(state, secret.slice(at + 1))
    ? "password"
    : null;
}

const knownPrincipal = (username: string) =>
  // The refused principal is listed in the directory and is one the mock will
  // not seal a session onto, in either direction (see `REFUSED_USER`).
  username !== REFUSED_USER &&
  (username === USER ||
    username === TARGET_USER ||
    // The agent principal is a real account in the directory, so it
    // authenticates by itself and an admin may also impersonate it to manage it.
    username === AGENT_ADDRESS ||
    // The impersonation probe acts on a real account from the directory, the
    // way a force would; the directory principals are valid targets for a
    // master that holds the right (group principals are refused separately).
    principals.some((p) => p.email === username));

/**
 * Authenticate the request and say who it acts as.
 *
 * Two shapes of username: a plain principal, and Stalwart 0.16's composite
 * impersonation username `{target}%{master}`, which authenticates as the
 * target using the *master's* credentials. The mock reproduces what the 0.16
 * source does (checked 2026-09-07, stalwartlabs/stalwart `authentication.rs`,
 * v0.16.21; re-verify against a live server with a dated comment per repo
 * convention): the username splits at the first `%`; a master identical to
 * the target is not impersonation; app passwords are refused for
 * impersonation; and the master must hold the impersonation right, which
 * `/api/account` reports as the `impersonate` permission (ADR 0001) — the
 * demo holds it exactly when it is a Stalwart admin, matching the live
 * server where the admin role bundles it.
 *
 * Group principals never authenticate, directly or as an impersonation
 * target — Stalwart has no credential for them. Members reach the group's own
 * account through their own session instead (ADR 0004); the mock reproduces
 * the refusal -- with a 401, as `unauthorized` sends -- so no surface can lean
 * on group impersonation. The client reads 401 and 403 alike
 * (`fetchUpstreamSession`); a live server refuses an unknown address with 401
 * and a group mailbox with 403 (confirmed live on 0.16.23, 2026-09-24), both of
 * which the client reads the same way as the mock's 401.
 */
const isGroupPrincipal = (username: string): boolean =>
  principals.some((p) => p.type === "group" && p.email === username);

/**
 * The account a known individual actually owns. Impersonation lands on the
 * target's own account: the demo's, the target principal's (ADR 0001).
 * Group principals are refused before this runs; directory individuals the
 * mock does not give an account to resolve to the demo account, matching a
 * probe that only ever names a real account.
 */
const principalAccountId = (username: string): string => {
  if (username === USER) return ACCOUNT;
  if (username === TARGET_USER) return TARGET_ACCOUNT;
  if (username === AGENT_ADDRESS) return AGENT_ACCOUNT;
  return ACCOUNT;
};

function resolveIdentity(req: IncomingMessage): Identity | null {
  const h = req.headers.authorization ?? "";
  if (!h.startsWith("Basic ")) return null;
  const raw = Buffer.from(h.slice(6), "base64").toString();
  const sep = raw.indexOf(":");
  if (sep < 0) return null;
  const u = raw.slice(0, sep);
  const p = raw.slice(sep + 1);
  const at = u.indexOf("%");
  if (at >= 0) {
    const target = u.slice(0, at);
    const master = u.slice(at + 1);
    if (target === master) {
      // Stalwart drops a master identical to the target: a plain login.
      return resolvePlain(target, p);
    }
    // The mock has one impersonator: the demo user. A composite naming any
    // other master (or target) fails like an unknown account; the master
    // must hold Stalwart's `Impersonate` permission, which the resolved
    // permission list reports (ADR 0001). A group principal as target is
    // refused like a real 0.16 server (see above).
    if (master !== USER) return null;
    if (!validCredential(master, p, true)) return null;
    if (!permissionsOf(master).includes("impersonate")) return null;
    if (!knownPrincipal(target) || isGroupPrincipal(target)) return null;
    return {
      username: target,
      accountId: principalAccountId(target),
      appPassword: false,
    };
  }
  return resolvePlain(u, p);
}

function resolvePlain(username: string, secret: string): Identity | null {
  if (!knownPrincipal(username) || isGroupPrincipal(username)) return null;
  const kind = validCredential(username, secret, false);
  if (!kind) return null;
  return {
    username,
    accountId:
      username === TARGET_USER
        ? TARGET_ACCOUNT
        : username === AGENT_ADDRESS
          ? AGENT_ACCOUNT
          : ACCOUNT,
    appPassword: kind === "app-password",
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

/** The session-level capabilities: identical for every principal. */
const sessionCapabilities = {
  [CAPABILITIES.core]: {
    maxSizeUpload: 50000000,
    maxConcurrentUpload: 4,
    maxSizeRequest: 10000000,
    maxConcurrentRequests: 4,
    maxCallsInRequest: 16,
    maxObjectsInGet: MAX_OBJECTS,
    maxObjectsInSet: MAX_OBJECTS,
    collationAlgorithms: ["i;ascii-casemap"],
  },
  [CAPABILITIES.mail]: {},
  [CAPABILITIES.submission]: {},
  [CAPABILITIES.mdn]: {},
  [CAPABILITIES.vacation]: {},
  [CAPABILITIES.webpushVapid]: {
    applicationServerKey:
      "BBvig2GPmqohMJJHMzp6bTKviHibYiVCyAY8gdq2fPhS-9YfO9_0TnhMyZ0a0JxTsbCqd3zm1rEiXsXsL3jveJY",
  },
  [CAPABILITIES.emailpush]: {},
  [CAPABILITIES.sieve]: { implementation: "mock" },
  [CAPABILITIES.calendars]: {},
  [CAPABILITIES.calendarsParse]: {},
  [CAPABILITIES.contacts]: {},
  [CAPABILITIES.contactsParse]: {},
  [CAPABILITIES.principals]: {},
  [CAPABILITIES.availability]: {},
  [CAPABILITIES.quota]: {},
  [CAPABILITIES.blob]: {},
  [CAPABILITIES.filenode]: {},
};

/** The capabilities of a principal's own account. */
const personalCapabilities = (): Obj => ({
  [CAPABILITIES.mail]: {},
  [CAPABILITIES.submission]: {
    maxDelayedSend: MAX_DELAYED_SEND,
    submissionExtensions: {
      FUTURERELEASE: [],
      SIZE: [],
      DSN: [],
      DELIVERYBY: [],
      "MT-PRIORITY": ["MIXER"],
      REQUIRETLS: [],
    },
  },
  [CAPABILITIES.vacation]: {},
  [CAPABILITIES.mdn]: {},
  [CAPABILITIES.sieve]: {},
  [CAPABILITIES.calendars]: {},
  [CAPABILITIES.contacts]: {},
  [CAPABILITIES.principals]: {},
  [CAPABILITIES.quota]: {},
  [CAPABILITIES.filenode]: {},
  ...(NO_REGISTRY ? {} : { [STALWART_REGISTRY]: {} }),
});

/**
 * The JMAP session resource, per principal.
 *
 * The mock knows three principals: the demo user, whose session also lists
 * the account somebody shared with them and the two group mailboxes (ADR
 * 0004); the agent principal, whose session lists the group
 * accounts it was granted and nothing else of anybody's; and the target
 * principal of the impersonation flows (ADR 0001), whose session is a single
 * fresh personal account. Admin state is not a
 * session fact — it lives in the `/api/account` permission list (ADR 0001),
 * which is why no account in here marks an admin.
 *
 * The shared account carries the *same* capability list as a personal one,
 * because that is what Stalwart does -- checked on 0.16.19 (2026-08-27),
 * where a shared account advertised mail, calendars, contacts and the rest,
 * identical to a personal one, whatever had actually been shared. Giving the
 * mock a truthful shared account is the only way to exercise the Files
 * "Shared with me" list, and the only way this stays honest about what can
 * be inferred from a capability, which is nothing.
 *
 * `authType` is the one thing this document carries that a real 0.16
 * session resource does not: the proxy needs to know whether the session may
 * be put behind the forced-password-change wall (ADR 0001), and Stalwart's
 * session resource does not expose how the principal authenticated (checked
 * 2026-09-07, stalwartlabs/stalwart `crates/jmap/src/api/session.rs`, v0.16.21;
 * re-verify against a live server with a dated comment per repo convention).
 * The mock reports it because it validates the secret itself; a real
 * deployment cannot distinguish app-password sessions today, so they are
 * treated as password sessions there.
 */
const sessionFor = (identity: Identity) => ({
  capabilities: sessionCapabilities,
  accounts: {
    /* A share is a person's business, a group is a membership. The agent is
       granted on the groups, so it is handed those accounts --
       and never the account somebody shared with the demo user. */
    ...(identity.username === USER
      ? {
          [SHARED_ACCOUNT]: {
            name: "grace@example.org",
            isPersonal: false,
            isReadOnly: false,
            accountCapabilities: SHARED_CAPS,
          },
        }
      : {}),
    ...(identity.username === USER || identity.username === AGENT_ADDRESS
      ? {
          [GROUP_ACCOUNT]: {
            name: "team@example.org",
            isPersonal: false,
            isReadOnly: false,
            accountCapabilities: SHARED_CAPS,
          },
        }
      : {}),
    /* `design@example.org` is the agent's own group: it grants the agent and
       not the demo user, which is the membership the group surfaces read -- the
       administrator who is not a member reaches it by the agent's grant. */
    ...(identity.username === AGENT_ADDRESS
      ? {
          [GROUP2_ACCOUNT]: {
            name: "design@example.org",
            isPersonal: false,
            isReadOnly: false,
            accountCapabilities: SHARED_CAPS,
          },
        }
      : {}),
    [identity.accountId]: {
      name: identity.username,
      isPersonal: true,
      isReadOnly: false,
      accountCapabilities: personalCapabilities(),
    },
  },
  primaryAccounts: {
    ...Object.fromEntries(
      [
        CAPABILITIES.mail,
        CAPABILITIES.submission,
        CAPABILITIES.vacation,
        CAPABILITIES.sieve,
        CAPABILITIES.calendars,
        CAPABILITIES.contacts,
        CAPABILITIES.principals,
        CAPABILITIES.quota,
        CAPABILITIES.filenode,
        CAPABILITIES.blob,
      ].map((capability) => [capability, identity.accountId]),
    ),
    ...(NO_REGISTRY ? {} : { [STALWART_REGISTRY]: identity.accountId }),
  },
  username: identity.username,
  apiUrl: `http://127.0.0.1:${PORT}/jmap/`,
  downloadUrl: `http://127.0.0.1:${PORT}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
  uploadUrl: `http://127.0.0.1:${PORT}/jmap/upload/{accountId}/`,
  eventSourceUrl: `http://127.0.0.1:${PORT}/jmap/eventsource/?types={types}&closeafter={closeafter}&ping={ping}`,
  state: String(state.n),
  ...(identity.appPassword ? { authType: "app-password" } : {}),
});

const sseClients = new Set<ServerResponse>();
/** One change: at what state it is visible, in which account, and what it did. */
type ChangeLogEntry = {
  accountId: string;
  state: number;
  created: string[];
  updated: string[];
  destroyed: string[];
};

/**
 * A change log for one data type, per account.
 *
 * Each entry records the account it happened in -- a real server answers
 * `/changes` per account, and one shared log would hand one account another's
 * mail -- and the state the change is visible at, which is what a
 * client asking from a recorded state is matched against. Those states are the
 * mock's own counters, so the comparison is numeric where a real server's state
 * strings are opaque.
 *
 * The window is bounded at 200 entries, and past it the oldest are dropped. A
 * caller that fell further behind than that is refused `cannotCalculateChanges`
 * -- what a real server answers, and what the client recovers from by starting
 * over from the state it is handed. Answering a truncated window as a complete
 * change set instead lost everything in between without a word, and left that
 * recovery path never exercised here. The window is far longer than any test
 * needs, so nothing but a deliberately stale `sinceState` reaches it.
 */
const CHANGE_LOG_WINDOW = 200;
function changeLog() {
  const entries: ChangeLogEntry[] = [];
  /** One account's highest state that a dropped entry carried. */
  const droppedThrough = new Map<string, number>();
  return {
    record(
      accountId: string,
      change: { created?: string[]; updated?: string[]; destroyed?: string[] },
      state: string,
    ) {
      entries.push({
        accountId,
        state: Number(state),
        created: change.created ?? [],
        updated: change.updated ?? [],
        destroyed: change.destroyed ?? [],
      });
      if (entries.length <= CHANGE_LOG_WINDOW) return;
      for (const dropped of entries.splice(0, entries.length - CHANGE_LOG_WINDOW))
        droppedThrough.set(
          dropped.accountId,
          Math.max(droppedThrough.get(dropped.accountId) ?? 0, dropped.state),
        );
    },
    /**
     * What one account changed after `sinceState`, or `null` when the window
     * starts after it: the changes in between are gone, so the caller cannot be
     * answered from what the log still holds.
     */
    since(accountId: string, sinceState: unknown): ChangeLogEntry[] | null {
      /*
       * A state the log cannot compare is refused, not answered: `NaN` compares
       * false against everything, so filtering with it returned an empty change
       * set — "nothing changed" for a client that may have missed everything,
       * which is the answer this log exists to refuse.
       */
      const since = Number(sinceState ?? 0);
      if (!Number.isFinite(since)) return null;
      if (since < (droppedThrough.get(accountId) ?? 0)) return null;
      return entries.filter((c) => c.accountId === accountId && c.state > since);
    },
  };
}
/** The Email changes, which is what a mail client reconciles from. */
const emailChanges = changeLog();
/**
 * The FileNode changes. Group chat (ADR 0004) rides this rail: a message is a
 * node created in the group account's `gilbert/chat` folder, and another
 * member's client re-syncs by asking what changed since the state it last saw
 * -- the same shape Email/changes gives the mail stores. An update counts as
 * much as a create: a document rewritten in place and one removed again are
 * both unseen by a client told about creates alone.
 */
const fileNodeChanges = changeLog();
/**
 * The ContactCard changes, there for the same reason as the other two: the
 * store reconciles what it holds against a pushed change, and a mock that
 * answers an empty list whatever happened leaves that path never exercised
 * here -- so a bug living in it is unreproducible against the mock.
 */
const contactCardChanges = changeLog();

/**
 * The CalendarEvent changes (ADR 0038): a calendar `watch` is a rule woken by an
 * event written in the group's account, and the reading asks this log for it the
 * way it asks about mail and Files.
 */
const calendarChanges = changeLog();

/** The refusal a `/changes` gets when its `sinceState` is past the window. */
function cannotCalculateChanges(type: string): MethodError {
  return new MethodError(
    "cannotCalculateChanges",
    `The ${type} state given in sinceState is older than this server's change log.`,
  );
}

/**
 * One page of a change log, as the server pages it.
 *
 * A caller asks for a page with `maxChanges`, and the mock answers at most that
 * many changes and says `hasMoreChanges` when it held more, with `newState` an
 * intermediate state: the point the rest resumes from, not the account's current
 * one. What it does **not** model is the server's own ceiling on the page — a
 * real server answers `min(maxChanges, changes_max_results)`, so a page may be
 * shorter than the caller asked for (`crates/jmap/src/changes/get.rs`,
 * v0.16.26). Nothing here rests on that ceiling: the reading loops on
 * `hasMoreChanges` and never on the page being the size it asked for
 * (`agent/events.ts`), so a mock that honours the caller's page is the paging
 * loop's whole exercise, and a mock that always answered the whole window would
 * leave every loop unexercised here. Without `maxChanges` the whole window is
 * answered, which is what a caller that does not page asks for.
 */
function pageChanges(
  accountId: string,
  type: string,
  relevant: ChangeLogEntry[],
  sinceState: unknown,
  maxChanges: unknown,
) {
  const page =
    typeof maxChanges === "number" && maxChanges > 0
      ? relevant.slice(0, Math.floor(maxChanges))
      : relevant;
  const hasMoreChanges = page.length < relevant.length;
  const last = page[page.length - 1];
  const pick = (k: "created" | "updated" | "destroyed") => [
    ...new Set(page.flatMap((c) => c[k])),
  ];
  return {
    accountId,
    oldState: String(sinceState ?? "1"),
    newState: hasMoreChanges && last ? String(last.state) : stateOf(accountId, type),
    hasMoreChanges,
    created: pick("created"),
    updated: pick("updated"),
    destroyed: pick("destroyed"),
  };
}

function broadcast(types: string[], accountId: string = ACCOUNT) {
  /* Each type carries its own state, the way a real StateChange does: a client
     that watches mail must not be told FileNode's state as if it were Email's. */
  const payload = `event: state\ndata: ${JSON.stringify({ "@type": "StateChange", changed: { [accountId]: Object.fromEntries(types.map((t) => [t, stateOf(accountId, t)])) } })}\n\n`;
  for (const c of sseClients) c.write(payload);
}

/** Exported so tests can drive the mock in-process and shut it down. */
export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  /*
   * The mock's clock, moved by whoever is testing it (see `now`). It is
   * mock-only by construction -- no real server carries such a route, so
   * nothing in the product can come to depend on it -- and it answers before
   * authentication because its callers are tests that have not signed in yet.
   * The mock binds 127.0.0.1 and nowhere else, so it is not a remote control.
   */
  if (url.pathname === "/mock/clock" && req.method === "POST") {
    let body: { now?: string; advanceMs?: number } = {};
    try {
      body = JSON.parse((await readBody(req)).toString() || "{}") as typeof body;
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "the body must be JSON" }));
    }
    /* The instant the mock is being moved to, resolved before the offset is
       stored: the response reports that exact instant, so a test does not have
       to read a clock that is already ticking again. */
    let target: number | null = null;
    if (typeof body.now === "string") {
      const at = Date.parse(body.now);
      if (Number.isNaN(at)) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "now must be an ISO 8601 instant" }));
      }
      target = at;
    } else if (typeof body.advanceMs === "number" && Number.isFinite(body.advanceMs)) {
      target = now() + body.advanceMs;
    } else {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "send { now } or { advanceMs }" }));
    }
    clockOffsetMs = target - Date.now();
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ now: new Date(target).toISOString() }));
  }
  const identity = resolveIdentity(req);
  if (!identity) return unauthorized(res);
  if (url.pathname === "/.well-known/jmap" || url.pathname === "/jmap/session") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(sessionFor(identity)));
  }
  // The account info endpoint; the only place a server reports its edition
  // and the authenticated principal's resolved permission list (ADR 0001).
  if (url.pathname === "/api/account" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        permissions: permissionsOf(identity.username),
        edition: "oss",
        locale: DIRECTORY_LOCALE,
      }),
    );
  }
  if (url.pathname === "/jmap/" && req.method === "POST") {
    const raw = await readBody(req);
    /*
     * The request limits the session advertises, enforced here.
     *
     * A client reads them to size what it sends -- `maxCallsInRequest` is what
     * the web client chunks a batch by -- so a server that ignored them would
     * accept a request a real one refuses whole, and the chunking would be
     * untested. Both refusals are RFC 8620 §3.6.1's request-level error
     * (`urn:ietf:params:jmap:error:limit`, with the limit it applied named),
     * which is the one a client meets before any method runs: the request is
     * too large for the endpoint, not one call in it wrong.
     */
    const core = sessionCapabilities[CAPABILITIES.core];
    const limit = (name: string, detail: string) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "urn:ietf:params:jmap:error:limit",
          limit: name,
          status: 400,
          detail,
        }),
      );
    };
    if (raw.length > core.maxSizeRequest)
      return limit(
        "maxSizeRequest",
        `The request carries ${raw.length} octets, more than the ${core.maxSizeRequest} this server accepts.`,
      );
    const body = JSON.parse(raw.toString()) as {
      methodCalls: [string, Obj, string][];
      using?: string[];
    };
    if ((body.methodCalls ?? []).length > core.maxCallsInRequest)
      return limit(
        "maxCallsInRequest",
        `The request carries ${body.methodCalls.length} method calls, more than the ${core.maxCallsInRequest} this server accepts.`,
      );
    // A capability the server cannot parse fails the whole request, not the one
    // call that wanted it - which is why an over-eager `using` is so damaging.
    // Stalwart decides this by parsing the urn, not by looking it up in the
    // session, so a capability it hands out per-account is still usable here:
    // `urn:stalwart:jmap` never appears in the session-level capabilities and
    // the registry calls that name it work all the same.
    const known = new Set([
      ...Object.keys(sessionCapabilities),
      ...Object.keys(personalCapabilities()),
    ]);
    const unknown = (body.using ?? []).find((u) => !known.has(u));
    if (unknown) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          type: "urn:ietf:params:jmap:error:unknownCapability",
          status: 400,
          detail: `Unknown capability: ${JSON.stringify(unknown)}`,
        }),
      );
    }
    // The directory gate (`directoryGate`): a session the server will not let
    // query the directory is refused here, before any method runs, rather than
    // in a method answer — which is why a client that reads the directory has
    // to treat a refused request as a refused read.
    if (
      !directoryGate.open &&
      body.methodCalls.some(([name]) => name === "Principal/query")
    ) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          type: "about:blank",
          status: 403,
          title: "Forbidden",
          detail: "Directory queries are not allowed for this account.",
        }),
      );
    }
    const responses: [string, Obj, string][] = [];
    const touched = new Map<string, Set<string>>();
    const creations: Record<string, string> = {};
    for (const [name, rawArgs, id] of body.methodCalls) {
      methodCalls[name] = (methodCalls[name] ?? 0) + 1;
      const h = handlers[name];
      // The registry, and every x: method with it, arrived in 0.16.
      if (!h) {
        responses.push(["error", { type: "unknownMethod" }, id]);
        continue;
      }
      try {
        const args = resolveRefs(rawArgs, responses, creations);
        enforceLimits(name, args);
        const r = h(args, identity);
        responses.push([name, r as Obj, id]);
        for (const [cid, obj] of Object.entries(((r as Obj).created as Obj) ?? {})) {
          const newId = (obj as Obj)?.id;
          if (typeof newId === "string") creations[cid] = newId;
        }
        if (name.endsWith("/set") || name.endsWith("/import")) {
          const type = name.split("/")[0]!;
          const accountId = (args as Obj).accountId ?? ACCOUNT;
          const set = touched.get(accountId as string) ?? new Set<string>();
          set.add(type);
          touched.set(accountId as string, set);
        }
      } catch (err) {
        if (err instanceof MethodError)
          responses.push(["error", { type: err.type, description: err.message }, id]);
        else
          responses.push(["error", { type: "serverFail", description: String(err) }, id]);
      }
    }
    if (touched.size) {
      /*
       * The session state does not move for a data write, and that is the point
       * of it: `sessionState` describes the session resource -- which accounts
       * this session holds and what they advertise -- while a `/set` moves the
       * per-type state of one account. A mock that advanced both together made
       * every mark-read, every chat message and every document write look like
       * a change to the account set, which is what a client refreshes its whole
       * session for (ADR 0013 reads the group list from it); a test built on
       * that signal was therefore calibrated against the wrong one. What a write
       * does move is announced just below, as the `StateChange` a reader acts
       * on.
       *
       * ADR-0013 OWED: session-state-on-a-write -- what a live 0.16 reports here
       * is unverified, and this mock has nothing that changes its session (its
       * groups and accounts are fixed), so the value it reports stays where it
       * was rather than guessing.
       */
      setTimeout(() => {
        /* A state change names the account that changed, so a group write is
           announced for the group's account — the reader's session has it too,
           and their client refreshes the shared view from there. */
        for (const [accountId, types] of touched) {
          broadcast(
            [...types, ...(types.has("Email") ? ["Mailbox", "Thread"] : [])],
            accountId,
          );
        }
      }, 50);
    }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({ methodResponses: responses, sessionState: String(state.n) }),
    );
  }
  if (url.pathname.startsWith("/jmap/upload/") && req.method === "POST") {
    const data = await readBody(req);
    const type = req.headers["content-type"] ?? "application/octet-stream";
    /*
     * An upload stores a blob and writes no node, so this simulation leaves
     * every state token where it was — which is point (d), answered by the
     * probe noted in `checkIfInState` (confirmed live on 0.16.21, 2026-09-11):
     * whether a real 0.16 server agrees. It matters because
     * the production write path uploads the blob **after** reading the token
     * and before the conditional write (`writeAppFileIn`), so a server that
     * moved the token on upload would refuse every conditional write that path
     * makes. The choice is pinned by `compare-and-set.test.ts` so a change here
     * is noticed rather than inherited.
     */
    /* The account in the upload URL is the account the bytes belong to, which
       is the one an upload answer names and the one a download must ask for. */
    const accountId = url.pathname.split("/")[3] ?? ACCOUNT;
    const blobId = putBlob(accountId, data, type);
    uploads.count += 1;
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ accountId, blobId, type, size: data.length }));
  }
  if (url.pathname.startsWith("/jmap/download/")) {
    /* The account in the path is the account the blob is held in: another
       account's id is not found here, as a real server answers it. */
    const [, , , accountId, blobId] = url.pathname.split("/");
    const b = blobOf(accountId, blobId);
    if (!b) {
      res.writeHead(404);
      return res.end();
    }
    /*
     * One byte range, as Stalwart 1.2.2 answers it: a 206 for a single range it
     * can serve, a 416 with a Content-Range naming the total size for one past
     * the end, and a strong ETag honoured through `If-Range`. Several ranges
     * are not a single range, so they get the whole file with a 200. The mock
     * still sends no `Accept-Ranges`, which is why the proxy says so itself.
     */
    const type = url.searchParams.get("accept") ?? b.type;
    const size = b.data.length;
    const etag = `"${createHash("sha256").update(b.data).digest("hex").slice(0, 32)}"`;
    const ifRange = req.headers["if-range"];
    const rangeAllowed = !ifRange || ifRange === etag;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ""));
    if (rangeAllowed && m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start < size && start <= end) {
        res.writeHead(206, {
          "content-type": type,
          "content-length": end - start + 1,
          "content-range": `bytes ${start}-${end}/${size}`,
          etag,
        });
        return res.end(b.data.subarray(start, end + 1));
      }
      res.writeHead(416, {
        "content-range": `bytes */${size}`,
        etag,
      });
      return res.end();
    }
    res.writeHead(200, {
      "content-type": type,
      "content-length": b.data.length,
      etag,
    });
    return res.end(b.data);
  }
  if (url.pathname.startsWith("/jmap/eventsource")) {
    /*
     * The `ping` query parameter, and what comes back for it.
     *
     * **Confirmed live on 0.16.21 (2026-09-06):** the interval is in **seconds**
     * — `data: {"interval": 30}` — where up to 0.16.20 the same field carried
     * milliseconds. The server floors it at 30 s (asking for 1, 2 or 5 all
     * answered 30 and pinged every 30 s) and honours anything above (45 pinged
     * at 45 s and said 45, 60 at 60 and said 60). `ping=0` disables pings
     * altogether; a value that is not a number at all — `abc`, or empty — is a
     * 400 before the stream opens.
     *
     * The first ping arrives one whole interval in, not on connect, so nothing
     * is written here: `flushHeaders` opens the stream on its own. A mock that
     * pinged immediately would let a client treat the first ping as an
     * connection-established signal and hang forever against the real thing.
     */
    const raw = url.searchParams.get("ping");
    const asked = Number(raw);
    if (raw === null || raw === "" || !Number.isInteger(asked) || asked < 0) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ type: "urn:ietf:params:jmap:error:notRequest", status: 400 }),
      );
    }
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    res.flushHeaders();
    sseClients.add(res);
    const interval = asked === 0 ? 0 : Math.max(asked, PING_FLOOR_SECONDS);
    const t = interval
      ? setInterval(
          () => res.write(`event: ping\ndata: {"interval": ${interval}}\n\n`),
          interval * 1000,
        )
      : null;
    req.on("close", () => {
      if (t) clearInterval(t);
      sseClients.delete(res);
    });
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}).listen(PORT, "127.0.0.1", () => {
  console.log(
    `[mock-stalwart] listening on http://127.0.0.1:${PORT}  (login: ${USER} / ${PASS})`,
  );
  console.log(
    `[mock-stalwart] run the app with: STALWART_URL=http://127.0.0.1:${PORT} npm run dev`,
  );
});

// Periodically inject a new inbox email to demo push
setInterval(() => {
  /* Demo traffic, and `MOCK_NO_DEMO=1` is what a test that measures a write
     into the account sets: an interval writing into the account is traffic from
     outside the thing under test. */
  if (NO_DEMO) return;
  /* `randomInt`, not `Math.random`: the pick becomes the `From:` of a message,
     and a sender drawn from a predictable generator is what code scanning
     refuses to reason about. Unpredictable demo traffic costs nothing. */
  const p = people[randomInt(people.length)]!;
  const injected = addEmail({
    from: [p[0]!, p[1]!],
    subject: `Live update ${new Date(now()).toLocaleTimeString()}`,
    daysAgo: 0,
    mailbox: "inbox",
    unread: true,
    html: true,
  });
  recount();
  /* The injected message is a real arrival: it moves the Email state and lands
     in the change log, so a client reconciling from a recorded state sees it. */
  bumpState(ACCOUNT, "Email");
  emailChanges.record(
    ACCOUNT,
    { created: [String(injected.id)] },
    stateOf(ACCOUNT, "Email"),
  );
  broadcast(["Email", "Mailbox", "Thread"]);
}, 120_000).unref();

// Post demo chat messages from other members every 30 s per group, so the
// chat panel's live rail has something to show in dev:mock and the group
// switcher has traffic in both teams (ADR 0004). A group's `gilbert/chat`
// folder existing means chat is provisioned -- the client's warm sync
// creates it at sign-in for a session that holds the group.
function postChatDemo(nodes: Obj[], accountId: string, senders: number) {
  const gilbert = nodes.find((n) => n.nodeType === "directory" && n.name === "gilbert");
  const chat = gilbert
    ? nodes.find(
        (n) =>
          n.nodeType === "directory" && n.parentId === gilbert.id && n.name === "chat",
      )
    : undefined;
  if (!chat) return;
  /* As in the inbox injection above: the sender is a header, so it comes from
     the CSPRNG. */
  const [name, email] = people[randomInt(senders)]!;
  const doc = JSON.stringify({
    v: 1,
    from: email,
    at: new Date(now()).toISOString(),
    text: `Live message ${new Date(now()).toLocaleTimeString()} — from ${name}`,
  });
  const id = `f${randomUUID().slice(0, 6)}`;
  nodes.push({
    id,
    parentId: chat.id,
    nodeType: "file",
    blobId: putBlob(accountId, doc, "application/json"),
    size: doc.length,
    name: `${id}.json`,
    type: "application/json",
    created: new Date(now()).toISOString(),
    modified: new Date(now()).toISOString(),
    myRights: fr(),
    shareWith: {},
  });
  /* A node the mock itself adds: the FileNode state moves first, so the change
     is recorded at a state its readers can advance to. */
  bumpState(accountId, "FileNode");
  fileNodeChanges.record(accountId, { created: [id] }, stateOf(accountId, "FileNode"));
  broadcast(["FileNode"], accountId);
}
setInterval(() => {
  if (NO_DEMO) return;
  postChatDemo(groupFileNodes, GROUP_ACCOUNT, 2);
  postChatDemo(group2FileNodes, GROUP2_ACCOUNT, 2);
}, 30_000).unref();
