---
name: gilbert-project
description: Project law and working conventions for the Gilbert repository (origin sequico/gilbert, mail core based on coffey-labs/ihasmail). Covers the Gilbert name and acronym, where ihasmail still legitimately appears (upstream and AGPL attribution only), architecture constraints, toolchain commands, and the change workflow. Load for any task in this repository.
metadata:
  short-description: Gilbert repo law & conventions
---

# Gilbert — project law

## 1. Identity

- The project is **Gilbert**, a backronym for **G**eneral-purpose **I**ntelligent **L**ifecycle **B**utler for **E**nterprise **R**esource **T**raceability. The canonical statement lives at the top of `README.md`; keep this skill and that file in sync.
- Gilbert is its own product, of which the mail client is one part. The mail
  client is based on Coffey Labs' **ihasmail** — the attribution, with its
  address, is in `NOTICE` — and remote `upstream` is no_push, `origin` is
  `sequico/gilbert`. Upstream is
  download-only (ADR 0002): releases are fetched directly by the merge that
  takes them in (ADR 0002) and the mail core merges them in, and nothing is
  contributed back.
  Ask before inventing product behaviour the acronym implies but
  the code does not have.
- **Snapshot mode**: files and comments describe the code as it is now; never
  narrate a rename or a migration — history lives in git. **Documents are
  edited in place too**, ADRs included: what a record describes changing means
  the record is rewritten in the same change, never superseded by a second one
  and never left narrating the version it replaced.
- Licence AGPL-3.0-or-later; `LICENSE` and `NOTICE` keep Coffey Labs' copyright (the mail core is their derivative work). Do not strip attribution.

## 2. Naming rule (the one that keeps every doc coherent)

- **Prose** about the product says "Gilbert".
- **Every code and build identifier is `gilbert`** — docs must match:
  `APP_NAME`
  default "Gilbert", package names `gilbert`/`@gilbert/*`, `GILBERT_VERSION`
  build arg, `X-Requested-With: gilbert`, the visible shell
  (title/manifest/login copy) and every product-naming UI string and catalog
  key, the app folder, the sieve script name, storage keys, MIME types, the
  `[gilbert]` log prefix and the `session.gilbert` extension. Full list:
  `gilbert-branding`.
- **`ihasmail` remains only where upstream's real name must stay**: the AGPL
  attribution in `LICENSE`/`NOTICE` — `NOTICE` being the only file that carries
  its addresses (ihasmail.org, docs.ihasmail.org, demo.ihasmail.com,
  git.coffeylabs.org/coffey-labs/ihasmail, the GitHub-era issues and PRs in
  ihasmail-github-archive) — and the lineage prose in `README`/ADR 0002, which
  names upstream and points at `NOTICE`, together with the per-commit record in
  `docs/upstream.md`, which quotes upstream's own history. **No public doc links to upstream** —
  not `README`, `FEATURES.md`, `KNOWN-ISSUES.md`, `ROADMAP.md` or an ADR — and
  a sentence that carried such a link is rewritten to stand without it. Never
  rename or unpresent the attribution itself.

## 3. Architecture law

- JMAP only, to Stalwart. No IMAP/POP3/SMTP fallback and no database of its own: everything durable lives in Stalwart; the container is disposable; with `IMMUTABLE=1` there is no writable filesystem, and nothing Gilbert keeps durably is on it anyway (sessions included).
- **The installation's configuration is one document in Stalwart** (ADR 0009): `installation.json` in the Master account's own `gilbert` app folder, read whole at boot (`bootstrap.ts` → `config.ts`'s `useConfiguration`), created on the first boot with the defaults and a generated app secret, and edited at Administration → Installation. The environment carries the handshake, the container's own facts, the image's facts and the operator's own switch — and nothing that the document decides for a booted process. `BASE_PATH` is the image's fact rather than a document field (the build argument and the container's copy are the same value), and a production process that states no prefix refuses to serve; a key that must not be the installation's (`BASE_PATH`, `GILBERT_AGENT_ALLOW_PRIVATE_PROVIDER`) is read from the environment and nowhere else — see `.env.example` for the list in a deployment's own words.
- `web/` = React 19 + TypeScript SPA (Vite): `src/jmap` (client/push/types), `src/store` (zustand: session, mail, compose, contacts, calendar, files, sieve, settings, mdn, scheduled, chat, groupLabels, knowledge, workorder, outbound), `src/lib` (incl. `src/lib/smime`: pure-TS S/MIME verification over WebCrypto), `src/views`, `src/ui`, `src/locales`. `server/` = Node + Hono proxy (`/api/jmap`, blob, upload, EventSource, image, ics) — responses compressed, the data path per-session rate-limited (`apiRateLimited`), with an optional `rawPushRelay` — and an in-memory mock Stalwart in `server/src/mock` (which serves really-signed S/MIME fixtures from `signedMessages.ts`).
- Standing values: graceful degradation per JMAP capability; fail loudly rather than quietly; sanitised HTML with remote images blocked; strict CSP; settings follow the account (`settings.json` in the account's Files) with localStorage only as a cache.
- **A client-side rule is asked from one module and guarded on the effect** (ADR 0013). The mail deletion rule is the worked example: `web/src/lib/mailDelete.ts` is the only place that answers what a delete does and who may take one, `store/mail/` asks it inside `destroy`, `emptyMailbox` and `destroyMailbox` — never only in the menu that draws the entry — and it answers **codes**, with the sentence composed where it is shown so a catalogue can translate it. It refuses every account that is not provably the reader's own (`isOwnMailAccount`), not "a group by the classifier": the group classifier answers nothing until the account probe has landed, so asking it would fail open in the window a boot sits in. The rule is a convention the client keeps and never a boundary — say so wherever it is described.
- The mock reproduces real-server quirks on purpose (per-account `urn:stalwart:jmap`, the conservative 2047-byte signature ceiling, Stalwart's calendar vocabulary, renumbering synthetic ids). Where mock and server disagree, ask a real server.

## 4. Toolchain and gates

- Node on the latest LTS line (24 today — the Dockerfile, CI, engines and @types/node all say the same one), npm workspaces. `npm install` once.
- `npm run dev` (real Stalwart) · `npm run dev:mock` (demo@example.com / demo, mock on :8788) · `npm run dev:mock:no-future-release` · `npm run dev:mock:no-keyword-sort` · `npm run typecheck` · `npm test` (vitest for web, node:test for server) · `npm run build` · `npm start` · `npm run prepush:full` (alias of `check:ci`).
- i18n: `npm run i18n:coverage`, `npm run i18n:check`; catalogs in `web/src/locales/*.ts`.
- Lint + format: **Biome** (`biome.jsonc`) via `npm run lint` / `npm run lint:fix`; part of `prepush` and of the CI release pre-check. The config is calibrated to this repo's measured style and its off-rules are deliberate and commented — never re-enable a disabled rule just to silence a file; adjust the code or argue the rule.
- **A file is written in the shape Biome prints, not reformatted after.** `biome check` is both the
  formatter and the import organiser (`assist/source/organizeImports`): two-space indentation, lines
  wrapped at 90 columns, double quotes, semicolons, trailing commas, and imports sorted by group —
  package specifiers (including `@gilbert/*`) alphabetically first, then the `@/…` aliases, with a new
  import placed inside its group rather than at the top of the file. The push gate refuses anything
  else, so the cheapest repair for a finding is `npm run lint:fix` on the touched files, folded into
  the unit's own commit — never a second "format" commit and never a disabled rule.
- **CodeQL runs with the release, on GitHub only** (ADR 0023): `.github/workflows/codeql.yml` is called by `release.yml` as a pre-check (nothing is cut on an unclean analysis) and runs weekly and on demand besides; it is deliberately not in the per-push gate. There is **no local analysis and no local toolchain** — no script, no `CODEQL_CLI`, no database built in a checkout. A finding the hosted run prints is work to do in the same change, like any other finding a gate prints.
- Version comes from git at build time: `node scripts/version.mjs`; nothing writes a version into the tree.
- Done means: typecheck passes, the relevant tests pass, the diff has been read, and claims are verified against tests or a live server — not exit codes alone.
- Code comments, documentation and every commit message are written in **English** (repo-wide rule set by the owner). Chat replies follow the user's language — the chat is not repo content.

## 4b. Claims, documents and tests

A comment, an ADR sentence and a `FEATURES.md` bullet are **claims about the
code**, and this repo's recurring defect is a true sentence standing beside
code that stopped matching it. Three habits keep the two together:

- **Write only what you read.** Documentation written beside code that is still
  being written — by a peer agent or by you — describes the tree, never the
  work in flight. Verify the line you are describing; if it is not there yet,
  either wait or say nothing about it.
- **A change that falsifies a claim fixes the claim in the same diff.** Grep the
  sentence you just invalidated: the old behaviour usually survives in another
  file, a test's comment or an ADR. Every record is edited in place — `Proposed`
  and `Accepted` alike — so an ADR always states the decision as it stands and
  git holds the version before it. **A new number is the owner's to grant**: a
  record is minted only on explicit authorisation, otherwise the decision is
  carried by the record that already covers it (`AGENTS.md`, *Architecture
  decisions*). A number once granted is not reused for a different decision.
- **Every mechanism the ADR names has a test that fails if the mechanism is
  removed.** A test that only shows the code runs proves nothing about the
  guarantee. When a review names something as untested, the fix includes the
  test. A mock standing in for a server behaviour pins that assumption with a
  test next to the simulation, and the live probe it owes is written down as
  owed (see `gilbert-stalwart`).
- Reordering an effect against its intent line is a change to what a stored
  document means: run that area's tests before calling it safe.

Parallel writers (fleet work): one writer per file, disjoint `write_roots`, and
expect a peer's writes in the same checkout to cost a read-only child its
`bash` — that child verifies by reading and says what it could not run, and
**every gate stays in the parent**.

Companion skills: string/i18n work loads `gilbert-i18n`; anything settings- or policy-shaped loads `gilbert-settings`; Global contacts loads `gilbert-global-contacts`.

## 3b. The agent vocabulary and what the agent is

- **Three words, and they are not synonyms.** One **Master** is the principal
everything belongs to: the account in Stalwart (`gilbert@…`), its address, its
password, its grants and the model it uses. Its **agent** is the process that
acts as it, and it runs inside `gilbertserver`. An unqualified **"worker"** means
the browser's service worker and nothing else.
- **The agent's decisions are six records, and the tree carries them.**
**ADR 0038** (the whole shape — areas, four verbs, the change as trigger, the turn,
and a person's yes; it replaced 0027 and 0031), **0028** (what it decides and what only a person
decides, an override being an administrator's and proved by the directory),
**0029** (the conversation is the chat, and a mail is a change), **0030** (a run is a
document, and the record is the product), **0032** (one installation claims
its agent) and **0033** (its memory is a graph of facts it recalls). Each record's `Implementation` line says what
the tree carries and what it still owes, and it is the truth about the tree
rather than a summary of the design: read it instead of assuming. The
catalogue and its authority guard are `server/src/agent/tools.ts` — four verbs over
`server/src/agent/tools/jobs.ts` — the model's turns are `server/src/agent/model.ts`,
and the loop that works a run is `server/src/agent/loop.ts`, which the server's
own boot starts with itself (`server/src/agent/supervisor.ts`, a pass every ten
seconds over the groups the Master holds, read from the mail server on each
pass). **The conversation is the group's chat**: `say` reports and `ask` parks the
run on a person's answer; nothing is sent by mail — an outward message is a draft a
person sends (ADR 0038) — a mail continues no run and authorises nothing, and the
pass reads one for its sender, its subject and its words
(`readMessageForPass`, `agent/tools/mail.ts`).
- **Identifiers follow those words.** Two halves: the names, and the things that
are contracts rather than names — a field in a document an installation has
already written, a refusal code a client composes a sentence from, an environment
variable an operator set. A contract moves with every reader and writer of it in
one change, or it does not move at all: `GILBERT_AGENT_*` is the Master's
handshake and the operators' spelling, and it stays.

## 5. Change workflow

- Read `README.md` and the affected area before editing; smallest coherent diff; report adjacent issues rather than silently expanding scope.
- Commit is automatic: each finished unit lands on its own, with no per-turn
  request (owner decision 2026-09-24). A push still needs the owner to say it in
  the current turn.
- **Releases are manual.** The user calls releases by hand; for now there are none and none are automated. Never tag, create a release, or trigger the upstream release/publish workflows (`.github/workflows/release.yml`, `publish.yml`) on your own.
- `SECURITY.md`, `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md` are Gilbert's own: the process they describe and the contact they name (`info@sequi.company`) are this project's, and upstream's attribution stays in `NOTICE`. Ask the user before changing the process they describe.
- A deep rename diverges from upstream and complicates every future sync — state that cost before doing one (see `gilbert-branding`).
- **Upstream is download-only (ADR 0002).** Upstream releases are fetched
  directly by the merge that takes them in (ADR 0002) — there is no mirror
  branch — and the mail core merges them in. Nothing flows back — no PRs to
  coffey-labs/ihasmail, no upstream-shaped
  fork, no un-renaming. The sync direction stays upstream → main.
- Syncing upstream: upstream's locale catalogs are a key-superset of Gilbert's trimmed ones and more complete — when catalog files conflict, adopt the upstream catalog wholesale rather than merging entries, then run `npm run i18n:check`. Upstream's `CLAUDE.md` and `.github/FUNDING.yml` stay excluded (owner decision); monitor `CLAUDE.md` for agent guidance worth porting into this file or the skills.
