---
name: gilbert-stalwart
description: Working directly with Stalwart in the Gilbert repository — the mail/collaboration server that holds every durable byte. Covers the 1.0 requirement and its live-verified behaviours and quirks, where the JMAP integration lives, what the mock server does and does not reproduce, administration and access-control facts (admin marker, impersonation), and how to check Stalwart's own docs and source. Load before touching any Stalwart-facing surface (JMAP calls, mock handlers, version gates, server auth, account/principal logic, FileNode storage).
metadata:
  short-description: Stalwart architecture, quirks & integration map
---

# Gilbert — working with Stalwart

## What Stalwart is here

Stalwart is the single binary mail + collaboration server that backs Gilbert.
Architecture law: **JMAP only, no own database, everything durable lives in
Stalwart**, container disposable. The Gilbert Node server is a thin proxy
(sign-in, sealed sessions, `/api/jmap` forwarding and the public facts
`/api/config` serves) and
the web client speaks JMAP directly through it. There is no other store: no
Postgres behind Gilbert, no volume that matters, no server-side files for
account data.

- **Version floor: Stalwart 1.0.** Sign-in refuses anything older, once, with
  a clear message (`server/src/routes/account.ts`). The server publishes no
  usable version — it answers `1.0.0` wherever it answers at all — so the gate
  reads the **FileNode shape** instead: `fileNodeWireIsV1` (`server/src/appFolder.ts`)
  asks for one node with `properties: ["@type"]` and refuses an answer that
  carries no kind, which is 0.16. **Read the source at the newest release tag,
  never at a remembered one**: what the deployment runs is the newest release
  and `README.md`'s badge names it, while a version in a dated comment below is
  the version *that check* ran against. Assume 1.0 semantics, and when the
  server moves, re-read the dated comments before trusting them.
- **1.3.0 is the release the tree follows**: the README's badge names it, and
  1.0.x remains supported (the only version-specific shapes the client reads
  are the ones noted below). 1.3 also adds booking pages (`x:BookingProfile`,
  `x:BookingPage`, `x:Booking`, `x:BookingSlot`), meeting polls (`x:Poll`,
  `x:PollResponse`) and video-meeting providers; no Gilbert surface consumes
  those yet. The four client-visible `CalendarEvent/get`
  behaviours the client rests on are reproduced by the mock's
  `eventGetView`
  (`server/src/mock/recurrence.ts`): `baseEventId` is the master's id on a
  synthetic id and `null` otherwise; `recurrenceRule` and `recurrenceOverrides`
  named on a synthetic id answer `null` rather than being absent;
  `useDefaultAlerts` is the reader's own and reads `false` until set; and an
  empty `properties` list returns `id` alone, not every property. The dated
  comments elsewhere still name whatever release *they*
  ran against.
- **1.2 compiles a person's server-side rules and away reply into a read-only
  Sieve script named `managed`** (document id 0), while 1.0 keeps out of office
  in the server's own `vacation` script. The server's script runs only while it
  is the active script or the active script includes it — Gilbert's filter
  script runs it first with `include :personal :optional "managed";` (or
  `"vacation"` on 1.0 only while out of office is on), a personal (non-global)
  include in a script that `require`s the `include` extension. A script written
  before the include or under its older trailing form is repaired on the first
  read (`adoptServerScript`, `web/src/store/sieve.ts`). Both server scripts are
  listed under Filters › Advanced but are never edited or deleted from the
  client, and `SieveScript/set` refuses to destroy the active script with
  `sieveIsActive` — the store deactivates first, which is the step the refusal
  names. Saving out of office keeps the filter script on, and the Filters page
  turns it back on in one click when the server's script took over. `1.2` also
  adds `MDN/send` and `MDN/parse` (`urn:ietf:params:jmap:mdn`; Gilbert sends
  read receipts through `MDN/send` on 1.2+ and keeps the MIME fallback for
  1.0/1.1), availability working hours (`BUSY-UNAVAILABLE` in
  `Principal/getAvailability`, a status RFC 9591 already defines),
  `Identity/set`/`EmailSubmission/set` state tokens, server-side `x:MailRule`
  and `x:CalendarSettings`, and destroys push subscriptions whose endpoint
  answers 404/410. Gilbert's native **Mail rules** surface reads and writes
  `x:MailRule` and the `x:BlockedSender` / `x:SafeSender` lists directly
  (`web/src/store/mailRules.ts`), with the Sieve builder kept as the 1.0
  fallback; the privileged proxy allows those self-service writes even when
  administration is off. `FileNode/get` still answers `myRights` on directories only,
  and `CalendarEvent/get` still refuses `recurrenceOverrides` beside
  `utcStart`/`utcEnd` — both live-checked against the 1.2.0 source (2026-11-24).
- **Sieve `reject` accepts and mails a notice; `ereject` refuses** (RFC 5429).
  Since 1.2.1 the server's own mail rules use `ereject`, and its `reject` sends
  the sender an MDN rather than refusing the message. Gilbert's filter builder
  emits `ereject` and requires the extension (`rulesToSieve`,
  `web/src/lib/sieve.ts`); the stored rule keeps the word `reject`, which is
  what the editor shows.
- **The mock server** (`server/src/mock/index.ts`) emulates a 1.0 baseline in
  memory for `npm run dev:mock` (demo@example.com / demo) and for tests, plus
  the 1.2 MDN and `x:MailRule`/sender-list objects and the 1.2.2 strong-ETag and
  416 blob-range answers. It is deliberately faithful on the behaviours that
  bit us (see quirks) and generic elsewhere — when a refusal or field matters,
  the mock reproduces it and says so in a comment. `MOCK_FILENODE_V0=1` makes
  its FileNode reads answer as 0.16 did, which is what the sign-in probe's test
  needs. Keep mock parity when you change JMAP behaviour, and remember the mock
  proves nothing about a server nobody has asked: the two questions below are
  the ones only a live instance can answer. It carries no `managed` script and
  does not refuse a destroy of the active one: those 1.2 behaviours are pinned
  in the web store tests (`web/src/store/__tests__/sieve-managed.test.ts`),
  which drive the client against both answers.

## The JMAP surface Gilbert uses

Session capabilities the client expects (`server/src/mock/index.ts`): core,
mail, submission, vacationresponse, webpush-vapid + emailpush, sieve,
calendars (+parse), contacts (+parse), principals (+availability), quota,
blob, filenode. The URNs themselves are one record
(`server/src/shared/capabilities.ts`) that both tiers read — `CAP` in
`web/src/jmap/client.ts` and the server's own aliases in `jmap.ts` — so a
capability is spelled once and `urn:stalwart:jmap` sits beside the set rather
than in it, because the client never sends it. The client selects the account that owns a capability via
`ownAccountFor(...)` in `web/src/store/session.ts` — never assume the first
account. Shared accounts advertise the same capabilities as personal ones
(confirmed on 0.16.19), so capability lists reveal nothing about what is
shared.

Where the integration lives:

- `web/src/jmap/client.ts` — request chain, upload/download of blobs, auth
  handling (a 401 signs the client out by design).
- `web/src/jmap/types.ts` + `web/src/lib/filenode.ts` — the tree's own FileNode
  vocabulary; the wire's is 1.0's (`@type` with `File`/`Directory`/`SymLink`,
  `mediaType`), and `server/src/shared/filenode.ts` is the one boundary that
  translates between the two on both JMAP transports. Rights are four separate
  `myRights` fields.
- `server/src/app.ts`, `sessions.ts`, `crypto.ts` — proxy, the sealed sessions
  whose records live in the Master's app folder and are cached in memory, and
  sign-in. The server never holds a plaintext credential longer
  than the exchange; `IMMUTABLE=1` means no writable filesystem at all.
- `server/src/account.ts` — what sign-in learns from the account.
- `web/src/store/sieve.ts` — `GILBERT_SCRIPT = "gilbert"` (data name, kept).

## Where account data lives (the map that answers "where do I put this?")

- Settings that follow the account: `settings.json` inside the **`gilbert`**
  app folder in the account's own JMAP Files (`web/src/lib/appFolder.ts`),
  with signature images and over-sized signature HTML beside it. The folder is
  a real top-level FileNode, hidden from the Files view. localStorage is only
  a first-frame cache.
- Server-side JMAP objects, never client state: mailboxes/emails, identities
  (the conservative signature form is 2047 bytes of UTF-8 for 1.0–1.2.1;
  1.2.2's `maxSignatureSize` defaults to 100 KB but is not published to JMAP
  clients — see `web/src/lib/signatureHtml.ts`), calendar events, contacts,
  sieve scripts, principal/group structure.
- **Global contacts** (ADR 0019, `gilbert-global-contacts`): one `AddressBook` +
  `ContactCard`s in the **Master's** account, written only by an administrator
  from inside Contacts and **read by every account through a server route** — a
  Stalwart object, never a second store. A `shareWith` naming every account was
  live-probed and **cannot work**: Stalwart caps a share at **10 principals per
  item** (see the live questions below), so the route is the door. The same
  applies to the KB's company tier (ADR 0020).
- Installation policy: each account's own `installation-policy.json` in its
  `gilbert` app folder, published into every account by impersonation
  (`server/src/adminPolicy.ts`) and read at `GET /api/account/policy`. The
  installation's own configuration is `installation.json` in the Master's app
  folder (ADR 0009). `/api/config` serves only the image's public facts (name,
  source URL, image proxy, upload ceiling). An administrator is marked by a
  Stalwart permission (`isStalwartAdmin`, `server/src/upstream.ts`); there is no
  product-admin group.
- **New durable state goes into Stalwart, never into a new file/DB on the
  Gilbert side.** Prefer an account's own Files (or the Master's own Files for
  the installation's documents) or a real JMAP object. If it must be readable before
  authentication, it is configuration, not account data.

## Quirks confirmed live — read before assuming

- **`CalendarEvent/get` may not ask for `recurrenceOverrides` together with
  `utcStart` or `utcEnd`**: the pair is validated before the read and refused
  with `invalidArguments` ("recurrenceOverrides cannot be requested together
  with utcStart or utcEnd"), which takes the whole call with it — a calendar
  asking for both draws nothing at all. `calendar_event/get.rs`, v1.0.0; seen
  live 2026-10-29. A window read wants the utc pair (exact instants per
  occurrence), an export wants the overrides, and the two lists are separate
  (`EVENT_PROPS` / `SERIES_PROPS`, `web/src/store/calendar/shared.ts`). The mock
  reproduces the refusal (`server/src/mock/index.ts`, and its own test).
- **A header property's form is checked, and a wrong form refuses the whole
  `Email/get`** (`is_allowed_form`, `crates/jmap-proto/src/object/email.rs` and
  `crates/jmap/src/email/get.rs`, v1.0.0; live: `header:List-Unsubscribe:asText`
  answered `invalidArguments`). Only `asRaw` is admissible for every header.
  `Subject`/`Comments`/`Keywords` admit `asText`; the address headers
  `asAddresses`; `Message-ID`/`In-Reply-To`/`References` `asMessageIds`;
  `Date`/`Resent-Date` `asDate`; the `List-*` family `asURLs`; and
  `Return-Path` and `Received` **raw alone**. `bodyProperties` is validated the
  same way. The mock reproduces the refusal (`HEADER_FORMS`,
  `server/src/mock/index.ts`). Live on 1.0.0: `header:List-Unsubscribe:asURLs`
  is accepted, and answered as the key with a `null` value where a message
  carries no such header — a wrong *form* is what is refused, not a name the
  server does not know, which it drops from the answer.
- `FileNode/query` **cannot filter by `name`**; name filters are matched
  client-side (`web/src/lib/appFolder.ts`). A filter the server does not know
  fails the whole query.
- **`CalendarEvent/query` text and expansion**: `filter: { text }` matches the
  title, the description and the locations, in any case, **by whole word** and
  with every word required ("japan" does not find "Japanese Garden Cafe");
  without `expandRecurrences` a series answers once, as its master at its first
  date; with it both `after` and `before` are required and the span must stay
  inside `maxExpandedQueryDuration` (P52W1D, refused above it with
  `expandDurationTooLarge`). The search index is built in the background, so an
  event saved a moment ago can be missing from the first search after it.
  `web/src/lib/calendarSearch.ts` carries the window arithmetic and the
  browser-side match for subscribed feeds.
- `FileNode/query` masks directories out of its own results before 0.16, so the
  client asks for them explicitly: on 1.0 the filter keeps the key `nodeType`
  and takes `File`/`Directory`/`SymLink`, **matched case-sensitively** — a
  lower-case `directory` silently matches nothing, live-verified on 1.0
  (2026-10-27) — and the shared boundary is what writes the value. A create or
  update carrying the old `nodeType` is refused with `invalidProperties`, which
  is the fail this tree hit live on 1.0. A property a `get` asks for and 1.0
  does not know is **dropped in silence**, not refused, which is why the version
  probe reads a missing kind instead of waiting for an error.
- `FileNode/set` returns **no `blobId` on create** — ask with a follow-up get
  (`nodeBlobId`).
- `FileNode/set` returns **no node**: a `created` entry carries `id`, the four
  timestamps and, for a file, `size`/`executable` — no `@type`, no `mediaType`
  (live-verified on 1.0, 2026-10-27). Read the kind back with a `FileNode/get`
  if it is needed; nothing in this tree reads it from a write's answer.
- `mediaType` is **absent** on a `Directory` answer rather than `null`; the
  boundary leaves the absent key absent, and readers take a default.
- The three live-verified pieces of 1.0's FileNode write path (2026-10-27, on a
  dedicated 1.0 instance): a create with `@type` (`Directory`/`File`) is
  accepted, `mediaType` on a create and on an update is accepted, and a kind
  written that way reads back as `@type` with the capitalised value.
- A create whose name a sibling already carries is **refused**, not accepted:
  `onExists` defaults to `Reject` and the answer is `alreadyExists` with the
  existing node's id in `existingId` (`FileNodeSetArguments` /
  `find_sibling_collision`, `crates/jmap-proto/src/object/file_node.rs` /
  `crates/jmap/src/file/set.rs`, v0.16.21; `tests/src/jmap/files/node.rs`
  asserts the id; live-verified on 1.0, 2026-10-27). `replace` / `rename` / `newest` exist but are opt-in. The
  comparison is name-within-parent and case-sensitive unless the request sends
  `compareCaseInsensitively`. What the code does with it: every
  read-then-create of a folder treats it as "somebody made it" and adopts the
  id, and a writer that means to **replace** does not look the name up at all —
  the refusal names the node, and writing the new bytes into it is an update of
  `blobId`/`type`/`size`, which is why a name on a level past the account
  read's page is still written over (ADR 0011). The mock reproduces the
  refusal, the id and the case-sensitivity (`server/src/mock/index.ts`,
  `FileNode/set`).
- A destroy of a **folder that still holds something** is refused unless the
  call carries `onDestroyRemoveChildren: true`, with `nodeHasChildren`
  ("Cannot delete non-empty folder."); with the flag the folder goes **with**
  its descendants, and an emptied folder goes either way. **Confirmed live on
  0.16.23 (2026-09-24) and on 1.0 (2026-10-27)**, where the answer destroyed
  the file and the folder together. What rests on it is the file manager's delete (which
  sends the flag, and has always sent it) and a **merge**'s last step, which
  deliberately does not: it destroys a folder it emptied, so a folder it did not
  empty stops the merge instead of disappearing with whatever landed in it
  meanwhile (ADR 0012). The mock models the refusal, the empty case and the
  cascade (`server/src/mock/destroy-non-empty-folder.test.ts`).
- Unshared nodes report `shareWith: {}`, not `null` (0.16.19, 2026-08-27) —
  test with `Object.keys(...).length`.
- Stalwart refuses writing `isSubscribed` on an address book shared
  read-only, but accepts the same write on a shared calendar — the
  inconsistency `addedShares` in settings exists to paper over
  (`web/src/store/settings.ts`).
- The conservative identity-signature ceiling is 2047 **bytes of UTF-8**
  (1.0 through 1.2.1 enforce it; 1.2.2's configurable default is 100 KB but is
  not published, so Gilbert keeps the floor-safe form); over-long rich
  signatures are stored in Files and referenced by a
  `<!--gilbert:sig=…-->` marker (old stored signatures must stay readable —
  marker text is data, not brand surface).
- 2FA accounts sign in with an app password (Basic + `$<totp>` where needed,
  see the mock's `checkAuth`). In-product 2FA *switch-on* is not built;
  Stalwart's own flows are OAuth-based.
- The server does not publish its version to clients; Gilbert reports the
  edition and gates sign-in on >= 1.0 by reading the FileNode shape.

## Administration and access control (Stalwart side)

- Directory principals: individual accounts and **group mailboxes**. Gilbert's
  product admin = the configured permission marker in the account's own
  permission list (`isStalwartAdmin`, `server/src/upstream.ts`;
  `GILBERT_ADMIN_PERMISSION`, default `sysAccountCreate`), re-read on every
  privileged call; there is no product-admin group (ADR 0001). The installation's
  documents live in the Master's account, and the per-account policy in each
  account's own app folder. Creating accounts,
  groups, aliases, quotas is **Stalwart's own administration** (admin console /
  Management API / CLI) — out of product scope by ADR 0001. The read itself
  pages (`position`/`limit`, `calculateTotal`) and reports whether it reached
  the end of the directory; confirmed live on 0.16.23 (2026-09-24) that a real
  server pages the way the client assumes (see
  `scripts/probe-directory-paging.mjs`, below).
- **Group membership** is readable, from the account side only, over the
  **registry** (`urn:stalwart:jmap`) — not over the standard principals door.
  The capability is advertised **per account** (and in `primaryAccounts`),
  not in the session's top-level `capabilities`: ask it the way
  `hasStalwartRegistry` does, all three places.

  - every account record carries `memberGroupIds` (`{"e":true}`), which is
    account → groups; a **group** record carries no member list, and
    `x:Group/get` / `x:Group/query` answer `unknownMethod`; a group
    `Principal` carries `id`/`type`/`name`/`description`/`email` and nothing
    about its members.
  - the roster of a group is therefore `x:Account/query` with
    `filter: { memberGroupIds: <groupAccountId> }`, then `x:Account/get` on
    the ids it named (`properties: ["id","@type","emailAddress"]`, and
    `@type: "User"` is the member; the group's own record is not one).
    `memberGroupIds` is the **only** membership filter — `groupId` and
    `memberOf` are refused with `unsupportedFilter`; `ids: null` on
    `x:Account/get` answers every account, which is true but does not scale.
  - the door needs **`sysAccountGet`** (`x:Account/get`) and
    **`sysAccountQuery`** (`x:Account/query`). The built-in **User** and
    **Group** roles carry neither; **Tenant Administrator** carries both (and
    not `impersonate`); **System Administrator** carries everything. So a
    member cannot read their group's roster, and neither can an agent account
    that is only a member of it.
  - a credential without them is refused with a **method-level** error inside
    an HTTP 200 — `{"type":"forbidden"}` in `methodResponses`, not a status —
    which is why the caller reads the batch rather than the response code.
  - live-verified 2026-09-13 against a 0.16 instance (a member, a shared
    account, a group of three and an agent account among them), with the role
    table read from `x:Role/get`; `scripts/probe-group-membership.mjs` asks
    all of it and writes nothing.

  Gilbert spends it in one place: the chat's `@` picker reads the group's
  roster as the Master (`groupMembers` in `server/src/groupAccess.ts`, cached a
  minute, `null` when it cannot be read) and falls back to the transcript
  (ADR 0004).

- Stalwart 0.16 added **JMAP impersonation**: a principal granted the
  impersonation right can authenticate to JMAP as another user with a
  composite username `{target}%{master}` (target first), using the master
  account's credentials. Stalwart's `master` there is **its** word for the
  impersonating principal — in Gilbert that is the signed-in administrator
  (ADR 0001), which is why the code composes `{target}%{admin}`, and it is not
  the **Master** account of ADR 0009.
  **App passwords are refused for impersonation**
  (server source, `authentication.rs`). Consequences to design for: an
  administrator with impersonation can read and write any account's Files —
  including the `gilbert` app folder and its `settings.json` — through the
  same JMAP methods the client uses. The app folder is not a security
  boundary; enforcement (`policyEnforced`) is client-side and protects
  enforced keys from the user, not from whoever can write the account.
  Re-verify details against current docs/source before relying on them; the
  stalw.art doc pages are hard to scrape (heavy nav markup) — the GitHub
  source and the support forum are the reliable ground truth. A *refused*
  composite answers 401/403 — confirmed live on 0.16.23 (2026-09-24), an
  unknown address refused with 401 and a group mailbox with 403, and a composite
  naming an account the master may act as opening a session as it — which
  `fetchUpstreamSession` reads as a refusal;
  `scripts/probe-impersonation-refusal.mjs` asks it.
- Data at rest is Stalwart's business (encryptionAtRest is refused by the
  product — see ROADMAP: it is a one-way door); the Gilbert side adds no
  per-account encryption.

## The live questions the mock cannot answer

Each has a script in `scripts/` that asks a real instance: run by hand, never by
`prepush` (they need a live server and a credential). Each reads its own facts
from the environment, prints what the server actually answered, and exits
non-zero when an answer is not the one the code depends on. Run one before
trusting a new server version, then replace the note below with the answer, its
version and its date.

The three below were run against a live 0.16.23 installation on 2026-09-24 and
their answers are recorded, and the universal-share question was run against the
deployment on 2026-10-02 and is recorded below. The questions that remain owed
are ADR 0014's, kept in that record and asked by
`scripts/probe-degraded-statechange.mjs`.

### A share naming every principal — the cap (2026-10-02)

A `shareWith` naming every principal **cannot be written**: Stalwart refuses it
with `invalidProperties` / "Maximum number of shares per item exceeded (max:
10)", live-probed on the deployment against 14 principals. The property is
recognized on a **FileNode** — the refusal is the ceiling, not the type — so a
nested folder cannot be shared with an unbounded set of accounts either. An
installation-wide resource is therefore **served through a route**, not shared:
the KB's company tier (ADR 0020) and Global contacts (ADR 0019) both. The probe
did not record the server version; the cap is "10 per item" as answered.

### `scripts/probe-directory-paging.mjs` — the directory read's paging

Confirmed live on 0.16.23 (2026-09-24), for `fetchDirectoryPrincipals` in
`server/src/upstream.ts` (the admin Users surface, and the `/admin/policy`
fan-out that rests on `complete`): `Principal/query` is accepted with
`position`, `limit` and `calculateTotal` at the page size `directoryBatch`
derives from the session's `maxObjectsInGet`; the walk reaches the end of the
directory, and a reported `total` is the population and not the page — walked a
second time at `limit: 2` and compared id for id, with the page at the point the
walk stops empty; `position` is honoured rather than the first page served
again; `Principal/get` answers a page of ids as a list and the credential's own
account is an `individual`; and a `limit` far above the ceiling is served rather
than refused. The one part not asked is a credential outside the directory gate —
whether a closed gate answers 400, 403, or one refused method call; the client
reads either status as a denied read, so nothing depends on which.

If a server ever answers differently, these are the fallbacks the read already
carries, in the order of what each costs:

- **no `total`**: the walk ends on the empty page instead, one request later, and
  `total` is `null`. `complete` still means the walk reached the end; the publish
  records the population it could not count rather than one it invented.
- **`position` ignored, or a page that repeats**: the walk stops and reports
  `complete: false`, and `/admin/policy` then refuses to claim the installation
  carries the policy (`carrying = directory.complete && unreached.length === 0`).
  A partial publish that says so is the fallback, one request later than an empty
  page would have been.
- **`total` is the page size rather than the population**: there is no fallback in
  the code — the read stops after the first page *and reports `complete: true`*,
  which is the one answer that makes the publish's coverage claim false on an
  installation larger than a page. That answer stops the work, not just the run:
  the read has to reach the end without trusting `total`.
- **a `limit` the server refuses instead of clamping**: the read is safe only
  while the session advertises `maxObjectsInGet`, which is what the batch is
  clamped to. A session that advertises nothing asks 1000 blind, so the fallback
  there is a smaller `directoryBatch` — a code change.
- **a closed directory gate**: the read returns `{ denied }`, the Users surface
  says the server does not grant enumeration, and the client degrades to typing an
  address. That answer is expected, not a failure.

### `scripts/probe-impersonation-refusal.mjs` — what a refusal looks like

Confirmed live on 0.16.23 (2026-09-24), for `impersonateAs` in
`server/src/groupAccess.ts` (and the acting-check in `/admin/users`), with a
positive control: the master's own credential opens a session; a composite
naming an account the master **may** act as opens a session as it; and a
composite is refused with **401** for an unknown address and with **403** for a
group mailbox. Both refusal statuses are the ones `fetchUpstreamSession` reads
as a refusal, and the positive case shows that is a refusal and not a master
holding no impersonation right at all.

`fetchUpstreamSession` turns 401 and 403 into `UpstreamError(401)`, which
`impersonateAs` reports as "No such account, or it cannot be administered by
you." (a 404 at the surface). Every other answer is read the other way:

- **404, 500 or any other status**: `UpstreamError(…, 502)` — the admin surface
  reports an upstream failure instead of a refusal, and an administrator reads a
  broken installation where the honest answer is "no such account". The fallback
  is a code change (widen the refusal set in `fetchUpstreamSession`), not a hope.
- **200**: the composite authenticated as the target, `impersonateAs` returns a
  working session, and nothing refuses at all — the surfaces would act as an
  account the server should not have granted. There is no fallback: that answer is
  why this probe exists, and it stops the work.
- **a 200 that is not a session document**: `fetchUpstreamSession` throws where it
  parses one — neither a refusal nor an `UpstreamError`, so it leaves
  `impersonateAs` as an unexpected error and the route's own failure path answers
  it. The probe records that as its own answer rather than as a refusal.
- **the app-password case never reaches the server**: `impersonationAuthorization`
  returns null and `impersonateAs` answers 403 locally, which is why an
  app-password session cannot administer accounts whatever a server would have
  said. This probe therefore does not settle Stalwart's own app-password rule
  (read in `authentication.rs`, and enforced before the request leaves Gilbert).

Group membership is settled by the registry read above — these probes settle
neither it nor a group account's Files visibility (see `gilbert-groups`), nor
the directory's `type` vocabulary beyond `individual` and `group`.

### The spam filter's model header — `X-Spam-LLM`

OWED: that a live Stalwart with AI spam classification on writes `X-Spam-LLM`,
and in which of the two shapes `lib/spamScore.ts` reads — `<Category>
(<explanation>)`, or the filter's own `LLM_<category>_<confidence>` tag followed
by the explanation in parentheses. The mock reproduces both and pins them
(`server/src/mock/spam-model-header.test.ts`); what a live server writes has not
been seen from here. Ask it by fetching one delivered message with `Email/get`
and the property `header:X-Spam-LLM:asText`, then record the answer here with
the version and the date.

### `scripts/probe-group-subscriptions.mjs` — a member's own subscription

Confirmed live on 0.16.23 (2026-09-24), for `ensureSubscribed` in
`web/src/store/mail/` and the decision in ADR 0017: a **member may** write
`isSubscribed` on a folder of their group. `Mailbox/set` with
`update: {<folder id>: {isSubscribed: true}}` on a folder of a group the
credential is a member of answers `updated`, and the folder reads back
subscribed; no refusal was seen, so what a refusal wears is not recorded. The
client depends on nothing here: the same tree has read the server refuse that
field on an address book shared read-only while accepting it on a shared
calendar, so a refused write is retried after a 30-second back-off, only the
warning is logged once per outage, and the tree is drawn whole either way (a
tree that is not the reader's own never reads the field). It takes a **member's** credential and the group's address from
`GILBERT_MEMBER_ADDRESS`, `GILBERT_MEMBER_PASSWORD` and
`GILBERT_PROBE_GROUP_ADDRESS`, and subscribes one folder that lacks the field.
Whether a folder **moved** within the group keeps the member's subscription is
not asked; `GILBERT_PROBE_MOVE=1` asks it.

What the code does per answer, in the order of how much each costs:

- **`updated`, and the read back reports it subscribed**: the reconcile is
  ordinary work, and this is the answer recorded above.
- **a refusal, in any shape**: what is lost is every client but this one — the
  sidebar draws a shared tree whole without reading the field. The record's
  decision then stands only as far as the client that carries it, which is what
  its *What this rule is not* consequence has to say.
- **a method-level error inside a 200**: nothing changes in the code — the
  client reads the batch, and a failed `Mailbox/set` is an error it catches —
  but the sentence in the log is composed from the type, so record which type a
  refusal wears.
- **a move that drops the subscription**: the reconcile already re-applies it on
  the next read, so nothing in the product changes; what changes is a dated
  sentence saying whether a move the client did not make leaves a member
  unsubscribed until they look.

## Checking Stalwart's own material

- Docs: https://stalw.art/docs/ (current). Older material is archived under
  versioned paths (`/docs/0.15/…`); the current pages carry large navigation
  blocks and old-version sidebar duplicates — when scraping, look for the
  article body near the end or use the GitHub source instead.
- Source of truth for details: github.com/stalwartlabs/stalwart (e.g. the
  impersonation app-password refusal lives in `authentication.rs`). Read it at
  the newest release tag, and find that tag by asking rather than remembering:

  ```
  curl -s https://api.github.com/repos/stalwartlabs/stalwart/tags | grep '"name"' | head -3
  git clone --depth 1 --branch <newest tag> https://github.com/stalwartlabs/stalwart /tmp/stalwart
  ```

  A later patch release moves line numbers and can move behaviour, so a claim
  carried from an older tag is a claim about that tag. `README.md` and
  `FEATURES.md` name the version the live instance runs: that is the one to
  read unless the question is specifically about an older one.
- Community/answers: support.stalw.art forum threads frequently quote exact
  source lines with version context.
- In-repo ground truth: dated comments ("checked on <version> (<date>)") in
  `web/src/lib`, `web/src/store`, `server/src/mock` are the best record of
  what a real server does; extend them (date + version) when you confirm
  something new rather than trusting memory.

## What a push subscription actually covers (read at v0.16.22)

Read from Stalwart's own source rather than a live instance, and it corrects
what this file assumed about who a browser subscription reaches:

- A subscription is stored in the account that created it
  (`Collection::Principal` / `PrincipalField::PushSubscriptions`), but the push
  server registers each **verified** one for every account in that token's
  `member_ids()` — its own account **plus its group mailboxes**
  (`crates/services/src/state_manager/push.rs` `load_push_subscriptions`,
  `crates/common/src/auth/access_token.rs`). A member of a group is therefore
  woken by that group's mail whether or not the client decided anything about
  it. The pool is per **principal** and defaults to 15
  (`crates/registry/src/schema/structs_impl.rs`, `max_subscriptions`).
- `emailPush` is a **map keyed by account id**, one entry per account, each with
  its own `filter`, `properties` and `urgency` (`parse_email_push`). An entry for
  an account the token is not a member of is refused `forbidden`
  ("No access to one of the accounts in the emailPush map").
- An email event for an account with **no** `emailPush` entry is degraded to a
  plain `StateChange`, and so is a payload the server cannot build
  (`state_manager/push.rs`). A client that renders anything that is not an
  `EmailPush` as "new mail" shows a group's mail as a senderless notice.
- **One delivery is two pushes**: the storage transaction broadcasts a
  `StateChange` (`crates/common/src/storage/transaction.rs`) and the delivery
  broadcasts an `EmailPush` beside it (`crates/email/src/message/delivery.rs`),
  and both are POSTed to the same endpoint.
- A push `url` is **validated**: `https` only, no credentials, and no local or
  reserved address (`validate_push_url`) — so a push service on the same LAN as
  the server cannot be registered, and the refusal arrives as an
  `invalidProperties` on `url`. A subscription with **no `types`** means every
  type, not none (`Bitmap::all()`).
- A JMAP push filter is **email-shaped only**: `EmailPush.filter` is
  `Filter<EmailFilter>`, so there is no way to narrow a `FileNode` wake-up to a
  folder. `types: ["FileNode"]` wakes on every file write in every account the
  subscription serves, and the content has to be read back over `/api/jmap`.
- Only the **newest** unverified subscription of an account is sent a
  `PushVerification` per pass, throttled per account (`last_verify`) — one
  subscription per device is what keeps the handshake one code.

Where the client stands against this, and what is still owed a running server,
is ADR 0014.

## FileNode state, changes and push (verified live 2026-09-07)

FileNode is a first-class JMAP data type in Stalwart, not a second-class
citizen, and its changes ride the same push rail as Email:

- `DataType::FileNode` exists in the enum (value 18, serde name `"FileNode"`,
  `crates/types/src/type_state.rs`, present at the newest release tag). Capability URN
  is **`urn:ietf:params:jmap:filenode`** and must be in the request's
  `using` — omitting it fails with `unknownMethod`.
- `FileNode/set` returns `oldState`/`newState`; `FileNode/changes` works from
  a `sinceState` (live: reports `created`, `hasMoreChanges: false`).
  `FileNode/query` cannot filter by `name` (older quirk) and filters the
  server does not know fail the whole request.
- A `PushSubscription` accepts `types: ["FileNode"]` (no whitelist; parsed
  from the DataType enum) and the webpush POST is filtered per subscription
  by those types (`state_manager/push.rs: filter_types`). The event source
  accepts `?types=FileNode` and delivers
  `{"@type":"StateChange","changed":{<accountId>:{"FileNode": "<state>"}}}`.
  Live probe on the owner's test instance (claimed 0.16.21, 2026-09-07): create two
  nodes, `FileNode/changes` from the first state reported the second;
  eventsource with `types=FileNode` streamed the StateChange. Source of truth
  for details at any release tag (`crates/jmap/src/push/set.rs`,
  `crates/services/src/state_manager/push.rs`, `crates/jmap/src/api/event_source.rs`,
  `tests/src/jmap/files/node.rs`).
- Member sessions on a **group account** can create and destroy calendars and
  address books in the group's own account (live, freight/`e` on
  the owner's test instance, 2026-09-07) and can read the group account's Files
  (`FileNode/query` answers). The installation's own documents do not live in a
  group account; they live in the Master's, which the client's admin surfaces
  reach.
- Blobs uploaded but never referenced are not deletable through JMAP; the
  server's GC reclaims them. `FileNode/set` returns no `blobId` on create —
  ask with a follow-up get (`nodeBlobId`).

## Working rules

1. Stalwart holds everything durable — before adding storage, decide which
   Stalwart surface owns it (account Files, admin-group Files, or a JMAP
   object); never introduce a Gilbert-side database or volume.
2. When changing JMAP behaviour, keep `server/src/mock/index.ts` in step and
   say in a comment what the mock reproduces and what it does not.
3. Confirm server-version-sensitive behaviour against a real 1.0 server or
   the dated comments; note the check (version + date) in the code. Where only a
   real server can answer, the question is written down as owed (see *The live
   questions the mock cannot answer*) and asked by a `scripts/probe-*.mjs`
   script — by hand, since the gate has no server to ask.
4. UI copy names data by its literal name: the folder is `gilbert`, the sieve
   script is `gilbert` — "Gilbert" (capitalised) is only the product's
   visible name. When in doubt, follow `gilbert-branding`.
5. Server-side administration of Stalwart (accounts, domains, groups) is not
   something Gilbert does; design around it (group membership, policy docs)
   rather than reaching for the Management API without a decision.
6. **Conditional writes (`ifInState`) take a whole-account FileNode state**, not
   a per-document one: any unrelated write — a member's upload, another document,
   a prune in the same pass — invalidates it. The four questions it rests on are
   answered
   live (2026-09-11, `scripts/probe-conditional-writes.mjs`, 0.16.21), and
   these are its answers: `FileNode/set` honours
   `ifInState`; a stale token is refused as `stateMismatch` rather than
   `invalidArguments`; the token advances on every write that matters and does
   **not** advance on a blob upload. That last answer is what makes the
   production write path safe — `writeAppFileAt` uploads between the token read
   and the conditional write — and the mock reproduces every one of the four,
   pinned by `server/src/mock/compare-and-set.test.ts` so a change in the
   simulation fails loudly instead of being inherited.
