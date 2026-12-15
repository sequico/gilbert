# Upstream, commit by commit

Gilbert's mail core is based on upstream ihasmail, and upstream is
**download-only** (ADR 0002): releases are fetched by the merge that takes them
in and nothing goes back. `.github/workflows/upstream-watch.yml` asks, once a
day, whether the newest release is accounted for: its commit an ancestor of
`main`, **or** every work commit it adds carrying a row here. The second
question is what a hand-take needs — a hand-take never makes the release's own
commit an ancestor, so ancestry alone would report a release whose useful
commits were taken one by one as missing forever.

This file is the record that answers it: one row per upstream commit, with what
became of it. It is not a mirror and not a second history — the commits are
upstream's own (its shas), and the disposition is what a reader needs so that
what is already decided is not re-decided.

## The convention that keeps it true

A change that takes an upstream **commit** rather than a whole release records
the upstream sha in its own message:

    Upstream: <sha>

The mapping then lives in the history, and this table can be rebuilt from
`git log --grep='^Upstream: '` instead of being maintained by hand. Where a row
and the trailers disagree, the trailers are what is true.

## What is taken, and what is deliberately not

- **Taken**: security and hardening, performance, and client UX — brought in
  commit by commit, rebranded (`gilbert-upstream-rebrand`), with each collision
  decided rather than inherited.
- **Not taken, by decision**: upstream's own CI (this repository runs GitHub
  Actions), dependency bumps (its own Dependabot), upstream's docs and process
  files, and the **Administration surface** — ADR 0015 makes administration a
  door rather than a menu, so upstream's dashboard, tenants, roles and domains
  work is deliberately not the shape here. Refactors of upstream's internals
  are not taken either where they would collide with this tree's structure.

## The audited range

Every upstream commit since the last wholesale merge — release `v2026.9.10-pr328`
(`3c4f6a9f`) — up to release `v2026.9.27-ge5709b4` (`e5709b4`): 107
commits, of which 44 are in this tree (33 near-verbatim, 11 adapted), and the
rest are CI/infra (29), the administration surface (19), docs/i18n/process (8),
dependency bumps (5) and upstream's internal refactors (2).

`upstream/main` is at `ecf0fcd0` (2026-12-09), past release
`v2026.12.3-g852306b`; the sections below record every release since
`v2026.9.27-ge5709b4`, with one row per work commit.

The percentage is how much of a commit's added identifiers already exist in this
tree — a signal, not a proof: a hand-take that rebranded or adapted its code
reads lower than one applied near-verbatim. Nothing in security, performance or
UX is left to read.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `4517d154` | in | 99% | Split the extractable parts out of the mail store |
| `5b85c254` | in | 98% | Split the mock server along the section markers it already had |
| `d38dee7e` | in | 98% | Save contact photos inline, and load cards so avatars show |
| `dfe885a9` | in | 98% | Close the smaller gaps from the security review |
| `5855da0b` | in | 97% | Paint a full-screen composer above the others |
| `abb07acc` | in | 97% | Let the sidebar be resized by dragging its edge |
| `e158ebac` | in | 97% | Fold a push's follow-up requests together (#393) |
| `98e105ef` | in | 96% | Bound what a request can make the server hold |
| `f627bfc1` | in | 96% | The toolbar above an open message acts on that message (#414) (#417) |
| `36042040` | in | 95% | Sync contacts by what changed, and hold fewer calendar windows |
| `a607450a` | in | 95% | Keep the service worker's cache to the current build |
| `e2b4cc18` | in | 94% | Keep list refreshes within the server's limits and stop repeating them |
| `191c4e7e` | in | 93% | Ask before opening a shared item in a message |
| `4054f82c` | in | 93% | Stop duplicate push notifications and piling up subscriptions |
| `55fcbf72` | in | 93% | Harden the email sanitizer's CSS handling |
| `d992442b` | in | 93% | Offer the message's own format when replying (#407) (#408) |
| `ea034066` | in | 93% | List folders in sidebar order in the move-to picker |
| `05df758d` | in | 92% | Open the composer full screen, as a setting (#401) (#404) |
| `71d211a1` | in | 92% | Precompress the bundle, validate the shell, and pass byte ranges on |
| `ac4c4bd2` | in | 92% | Check component props for untranslated literals, and fail on a finding |
| `76cc2dee` | in | 91% | Point links at the new git host |
| `8a08c3d6` | in | 90% | Advertise byte ranges on downloads, and record the live checks |
| `bc366ac0` | in | 90% | Reorder folders by dragging, with special folders first (#402) (#405) |
| `01dc322a` | in | 100% | A reply to a self-addressed message follows its Reply-To (#415) (#416) |
| `0859936f` | in | 100% | Move a folder from its menu, with the same picker as moving mail |
| `4c7b2ec3` | in | 100% | Ask shared accounts together, and about files only when Files opens |
| `61390316` | in | 100% | Load the composer, previews, dialogs and other sidebars on demand |
| `8e9ca049` | in | 100% | Ignore a keydown that carries no key |
| `95395200` | in | 100% | Let the contact list be resized, and give the contact the rest of the page |
| `b5c07395` | in | 100% | Send account requests to the account's own Stalwart |
| `de71572b` | in | 100% | Follow Stalwart 0.16.22 in the mock |
| `f1234678` | in | 100% | Let go of old message bodies and of exported files |
| `f79915aa` | in | 100% | Drop a wrong issue reference from a comment |
| `c6dbcaef` | in (adapted) | 86% | Render only the message rows that changed |
| `82dc877f` | in (adapted) | 84% | Start at once on a device marked as your own (#395) |
| `07b39eb9` | in (adapted) | 83% | Call the app by its name in every sentence that names it (#406) |
| `88f9e6c5` | in (adapted) | 83% | Switching format keeps the original quote, not a flattened copy (#409) (#409) |
| `091782ae` | in (adapted) | 82% | Drag calendar events to another day in the week grid (#400) |
| `54b316ae` | in (adapted) | 81% | Report the stale keys that are stale, and remove them |
| `78697631` | in (adapted) | 80% | Open conversations in one request, and start them early (#392) |
| `2740129c` | in (adapted) | 78% | Keep only the app page as the app page (#396) |
| `c1181849` | in (adapted) | 78% | Match Shift+letter shortcuts (Shift+I, Shift+U) (#399) |
| `4c674604` | in (adapted) | 77% | Fetch the rest of a new build in the background (#394) |
| `f1638b2f` | admin surface — not taken (ADR 0015: a door, not a menu) | 95% | Offer administration only on a device marked as your own |
| `7c0e278e` | admin surface — not taken (ADR 0015: a door, not a menu) | 83% | Move Administration's section list into the folder pane |
| `15b1838e` | admin surface — not taken (ADR 0015: a door, not a menu) | 78% | Say every Administration refusal in the reader's language |
| `ce5eb04c` | admin surface — not taken (ADR 0015: a door, not a menu) | 78% | Show only the Enterprise notice on Tenants when the server is not Enterprise |
| `5f70e5e8` | admin surface — not taken (ADR 0015: a door, not a menu) | 76% | Say tenants are Enterprise only where the installation asks, as the demo will |
| `2e2724c5` | admin surface — not taken (ADR 0015: a door, not a menu) | 74% | Find Stalwart's administration instead of asking for it |
| `627422d7` | admin surface — not taken (ADR 0015: a door, not a menu) | 72% | Add Mailing lists to Administration |
| `82e21715` | admin surface — not taken (ADR 0015: a door, not a menu) | 72% | Add Administration, starting with accounts |
| `e2a531b6` | admin surface — not taken (ADR 0015: a door, not a menu) | 69% | Add Groups to Administration |
| `0054b8a3` | admin surface — not taken (ADR 0015: a door, not a menu) | 66% | Open Administration on a dashboard of what the role can read |
| `4787e8bf` | admin surface — not taken (ADR 0015: a door, not a menu) | 66% | Point from the dashboard to Stalwart's own administration |
| `79afc334` | admin surface — not taken (ADR 0015: a door, not a menu) | 66% | Record the groups run on the live server, and match its refusal shape |
| `7e46ddeb` | admin surface — not taken (ADR 0015: a door, not a menu) | 64% | Record the roles run on the live server, and drop the mock's made-up permission |
| `1dafb4bc` | admin surface — not taken (ADR 0015: a door, not a menu) | 63% | Add Domains to Administration |
| `fd104a1f` | admin surface — not taken (ADR 0015: a door, not a menu) | 61% | Add Tenants to Administration, and let an account be put in one |
| `430fc267` | admin surface — not taken (ADR 0015: a door, not a menu) | 56% | Filter accounts on @type, the name Stalwart uses |
| `40df0f65` | admin surface — not taken (ADR 0015: a door, not a menu) | 53% | Follow what the live server does with tenants and domains |
| `a00d07b4` | admin surface — not taken (ADR 0015: a door, not a menu) | 32% | Add Roles to Administration, with Stalwart's permissions in every language |
| `d279fe8f` | admin surface — not taken (ADR 0015: a door, not a menu) | 100% | Let an operator turn administration off |
| `ce683f94` | CI / infra — not taken (GitHub Actions here) | 97% | Bring FEATURES and KNOWN-ISSUES up to 0.16.22 |
| `d329b339` | CI / infra — not taken (GitHub Actions here) | 93% | Quoting follows the message's own image decision (#410) (#411) |
| `28acad68` | CI / infra — not taken (GitHub Actions here) | 90% | Say 0.16.22 in the README, and what it changed for a client |
| `64dbb30e` | CI / infra — not taken (GitHub Actions here) | 90% | Credit the testing to 0.16.22, where it was done |
| `e1f09041` | CI / infra — not taken (GitHub Actions here) | 90% | Move the weekly release off the top of the hour |
| `23557a72` | CI / infra — not taken (GitHub Actions here) | 89% | Quote images through the proxy, and unproxy them on the way out (#412) (#413) |
| `74982068` | CI / infra — not taken (GitHub Actions here) | 85% | Record the schema route working on production |
| `5027bd1e` | CI / infra — not taken (GitHub Actions here) | 81% | Record what Administration proved on the live server |
| `2c6df11e` | CI / infra — not taken (GitHub Actions here) | 80% | Point image references at the new registry |
| `8ce8f059` | CI / infra — not taken (GitHub Actions here) | 79% | Cut the README down to an introduction and links |
| `bb27501d` | CI / infra — not taken (GitHub Actions here) | 78% | Take the production server's domains out of KNOWN-ISSUES |
| `2441e473` | CI / infra — not taken (GitHub Actions here) | 76% | Give CI jobs IPv6 rather than a Node flag that did not help |
| `1ec9579d` | CI / infra — not taken (GitHub Actions here) | 71% | Add the pull request template CONTRIBUTING.md already refers to |
| `f3ee4ff6` | CI / infra — not taken (GitHub Actions here) | 71% | Document the fork CI approval gate in CONTRIBUTING.md |
| `9647ead8` | CI / infra — not taken (GitHub Actions here) | 70% | Point to the companion tools near the top of the README |
| `67aab801` | CI / infra — not taken (GitHub Actions here) | 64% | ci: add Gitea Actions workflows ported from .gitlab-ci.yml |
| `6e23c141` | CI / infra — not taken (GitHub Actions here) | 63% | Make the CI job environment match what the tests assume |
| `795fe43c` | CI / infra — not taken (GitHub Actions here) | 62% | Fetch the registry token from the public address, not the runner's |
| `0e63c5d9` | CI / infra — not taken (GitHub Actions here) | 58% | Cut the weekly release on GitLab |
| `bb133b88` | CI / infra — not taken (GitHub Actions here) | 57% | Let root jobs use a checkout the node job chowned |
| `6bfd105a` | CI / infra — not taken (GitHub Actions here) | 55% | Run CI on the self-hosted GitLab |
| `441fb07c` | CI / infra — not taken (GitHub Actions here) | 53% | Pin every action to a commit SHA |
| `a7d05217` | CI / infra — not taken (GitHub Actions here) | 50% | Announce releases on the community forum |
| `d7be002c` | CI / infra — not taken (GitHub Actions here) | 50% | ci: fail clearly when PACKAGE_TOKEN is missing |
| `540554c1` | CI / infra — not taken (GitHub Actions here) | 42% | Build published images with the version they report |
| `724ff0b0` | CI / infra — not taken (GitHub Actions here) | 25% | Let the deploy compute its version without node |
| `874d25a4` | CI / infra — not taken (GitHub Actions here) | 100% | Look tags up by exact ref in the weekly release |
| `8acb1b66` | CI / infra — not taken (GitHub Actions here) | 100% | Publish with a builder on the host's network |
| `d215d4e2` | CI / infra — not taken (GitHub Actions here) | 100% | ci: run socket-free jobs on the light label |
| `6ba89696` | docs/i18n/process — not taken (ours) | 94% | Spell license the US way |
| `05d1645a` | docs/i18n/process — not taken (ours) | 90% | Update nl.ts (#403) |
| `8bd7904a` | docs/i18n/process — not taken (ours) | 84% | Update nl.ts |
| `9840a537` | docs/i18n/process — not taken (ours) | 84% | Link Michael's profile from the Dutch credits |
| `aaa86e96` | docs/i18n/process — not taken (ours) | 84% | Credit Michael (mbjboon82) for the Dutch review |
| `fecae2ac` | docs/i18n/process — not taken (ours) | 84% | Translate English built from template literals in attributes |
| `d1731efd` | docs/i18n/process — not taken (ours) | 81% | Use American English spelling throughout |
| `4cb1945e` | docs/i18n/process — not taken (ours) | 78% | Update nl.ts |
| `e30fd73d` | in (adapted) | 64% | Take Dutch out of Beta with the native speaker's final review |
| `860e89fa` | dependency bump — not taken (own Dependabot) | 40% | Bump lucide-react from 0.477.0 to 1.45.0 |
| `30775292` | dependency bump — not taken (own Dependabot) | 30% | Bump @tanstack/react-virtual in the minor-and-patch group |
| `1a4377de` | dependency bump — not taken (own Dependabot) | 14% | Bump vitest from 4.1.11 to 5.0.0 |
| `61916b3a` | dependency bump — not taken (own Dependabot) | 11% | Bump concurrently from 9.2.4 to 10.0.5 |
| `b7b24559` | dependency bump — not taken (own Dependabot) | 11% | Bump jsdom from 26.1.0 to 30.0.1 |
| `bd6a605d` | refactor — not taken (collides with our structure) | 99% | Group six more clusters out of web/src/lib |
| `f7712b1c` | refactor — not taken (collides with our structure) | 38% | Group the admin and calendar modules, and stop calling screenshots docs |

## Release `v2026.10.5-g20c32ed`

Between `v2026.9.27-ge5709b4` (`e5709b4`) and `v2026.10.5-g20c32ed`
(`20c32ed`), upstream carries 36 commits, 18 of them work commits (the rest are
pull-request merges). Each row records where the reading stands, and a decision
moves the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `ee9ede87` | in | 100% | Let mail wider than the pane scroll sideways |
| `05f406b1` | CI / infra — not taken (GitHub Actions here) | 97% | ci: a cancelled GitHub run no longer reports failure to Gitea |
| `7619777a` | docs/process — not taken (ours) | 96% | Docs: eleven languages, with Turkish contributed by Hakan Arslan |
| `290cce57` | in | 95% | Keep an open message unread after Mark as unread |
| `ef33c0b1` | in (`fe4035f1`: one load per account, shared by every mount, so a remount mid-load cannot leave the pushes unarmed) | 95% | Finish the settings load when the tree remounts mid-load |
| `4fe51f43` | CI / infra — not taken (GitHub Actions here) | 94% | ci: make the image digest artifacts re-runnable |
| `1ebb1866` | process — not taken (upstream sends its issue reports to Gitea) | 92% | Send GitHub issue reports to Gitea |
| `e9f8c7bb` | docs/process — not taken (ours) | 89% | docs: point issues and discussions at Gitea and the forum |
| `13716952` | CI / infra — not taken (GitHub Actions here) | 89% | ci: run the github wait job on its own runner label |
| `d9fd0225` | CI / infra — not taken (GitHub Actions here) | 88% | ci: build on GitHub via the mirror, switchable with BUILD_ON |
| `a09bca80` | not taken — Squire 2.4.10 resizes an image in the body itself (handles and arrow keys); what this tree adds is the `width` attribute such a width needs for desktop clients | 85% | Resize images in the composer |
| `eeebfb5c` | CI / infra — not taken (GitHub Actions here) | 84% | ci: copy each release image to GHCR as a replica |
| `8cb14571` | CI / infra — not taken (GitHub Actions here) | 83% | ci: copy each release to GitHub after the tag build |
| `c725ba5c` | in (adapted to this tree's key set) | 39% | feat(i18n): add Turkish translation |
| `d03a9595` | not taken (the strings belong to the resize Squire already draws, and its handles carry no labels) | 38% | Turkish: the three image size strings |
| `22490d8` | in | 95% | Keep a narrow list's labels inside the row, on the sender's line |
| `33dc8be` | in (adapted: the same rule moved Dutch too) | 64% | Turkish out of Beta: it comes from a native speaker |
| `f8d282e` | in (adapted to this tree's send flow) | 90% | Never send a message twice; two small composer and sidebar fixes |

## Release `v2026.10.11-g1b6b5d0`

Between `v2026.10.5-g20c32ed` (`20c32ed`) and `v2026.10.11-g1b6b5d0`
(`1b6b5d0`), upstream carries 28 commits, 14 of them work commits (the rest are
pull-request merges). Each row records where the reading
stands, and a decision moves the row. The overlap column is the share of a
commit's added identifiers this tree already carries, where it was measured;
`—` where it was not.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `c1c4740` | in (this tree already counts ten translations) | 90% | Ten translations: count Turkish where the repo states the number |
| `c6ae1bd` | attribution — not taken (our `NOTICE` names Coffey Labs) | 50% | Name Coffey Labs LLC as the copyright holder |
| `78eafdb` | process — not taken (SECURITY/CONTRIBUTING/CODE_OF_CONDUCT are ours) | 50% | Send security and conduct reports to Coffey Labs LLC addresses |
| `3f7433ee` | docs/process — not taken (ours) | — | Say SECURITY.md covers a project in maintenance mode |
| `7f86167b` | docs/process — not taken (ours) | — | CONTRIBUTING: how to send a change without repository access |
| `062d709c` | docs — not taken (ours; a badge is a link to upstream, and `NOTICE` is where its addresses live) | — | README: add forum badge |
| `27548bd7` | docs — not taken (ours; same) | — | README: add Discord link |
| `15350085` | content — not taken (upstream's funding addresses stay in `NOTICE`) | — | Publish .well-known/funding-manifest-urls |
| `6303d653` | already ours — `dompurify` is `3.4.16` in `web/package.json`, in the lock and installed | — | web: bump DOMPurify to 3.4.16 (GHSA-p98j-92pf-mc4p) |
| `c8a259b1` | CI / infra — not taken (GitHub Actions here) | — | ci: discourse-release at fd5fc9f |
| `480876ed` | build — not taken (this image builds its own bases; a Docker Hub mirror is their build's concern) | — | build: pull base images through mirror.gcr.io |
| `28822cd2` | **in (adapted: this tree's suppression already takes `evenWhenFocused`, and the test button is the caller that needed it)** | — | Settings: the test notification shows in the tab you're in |
| `4b0a3dca` | in (already carried: `EventInstance.accountId` reaches every write about an event, and the editor offers the writable shared calendars, labelled with whose they are) | — | Calendar: write shared events in the account that holds them |
| `18a66114` | diagnosis recorded, not taken for now — a front door that authenticates answers an expired session with a redirect, which a `fetch` reports as a network error; this tree's own front door is Caddy with no sign-in of its own, so nothing here raises that redirect. Rows move when a deployment has one. | — | Sign in again through a front-door proxy when its session ends |

## Release `v2026.10.13-ge0e6aec`

Between `v2026.10.11-g1b6b5d0` (`1b6b5d0`) and `v2026.10.13-ge0e6aec`
(`e0e6aec`), upstream carries two commits — the dependency bump and its
pull-request merge — and the work commit's row records where the reading stands.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `df53301` | already ours — `concurrently` is `^10.0.6` in `package.json`, in the lock and installed | 31% | Update concurrently to 10.0.6 (GHSA-pqg4-j6r4-53mv) |

## After the newest release

`upstream/main` is at `e31a804`. From the newest release (`e0e6aec`) to it,
upstream carries twelve commits: two pull-request merges and the ten work
commits below. Each row records where the reading stands, and a decision moves
the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `b4167b2` | not taken (rests on the account switcher below, and adds a route that signs JMAP calls with another session's credential) | 96% | A narrow route to another signed-in account, for its push subscription |
| `58c933d` | not taken (rests on the account switcher below) | 95% | New mail in the other signed-in accounts: counts, a dot, and a notification |
| `4e2de30` | in (partly: the suggestion ranking, which now matches words in any order and ranks who you write to first; pasting a link over a selection and the image-size threshold are written for a `document.execCommand` editor, and this composer's is Squire — ADR 0025) | 93% | Composer: smarter suggestions, links over selections, big images attached |
| `0190262` | in | 92% | Templates remember who they're for |
| `aedcf74` | not taken, except its fix — this tree already links a background notification from the Inbox id in the briefing, which is what that fix introduced | 92% | Notifications with the app closed, for every signed-in account |
| `2002120` | UI refresh — not taken (it contradicts the UI law: a pill counter beside `.nav-count`, a new elevation, and a rail drawn for four modules where this app has five plus the agent's surfaces). What a Gilbert-side design pass may take is the folder-role tint and the pressed state | 92% | App rail, pill counts, tinted folder icons and raised controls |
| `60fd2be` | not taken (a change of product rather than a delta: several principals signed in at once changes the session model, what the account switcher means, and ADR 0014's one push row per device) | 91% | Account switcher: more than one account signed in at once |
| `3576e8e` | already ours — the mailbox is classified by the `Mailbox/get` probe (`web/src/lib/mailAccounts.ts`), the account switcher and the announcement of the reader's own mail while another mailbox is in view exist, and Stalwart does not deliver mail folder sharing | 91% | Open a group's mailbox, or folders someone shared, from the account menu |
| `6e78d74` | in (adapted: the reader's own account's book, and nothing collected while a group mailbox is in view) | 90% | Save the people you write to as contacts |
| `d2b3fda` | in (adapted: read in `lib/spamScore.ts`, beside the other headers the filter writes, and named as the spam filter's model rather than "the language model". The row in the message details is taken; the banner on mail in Junk is not, a Junk surface being a decision of its own) | 81% | Show the language model's opinion on a message |

`upstream/main` has since moved to `ba68b4f1`, five work commits further:

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `a03abab3` | already ours — `dompurify` 3.4.17, `hono` 4.13.12, `vite` 6.4.5 and `vitest` 5.0.5, with `npm audit` at zero; upstream also moves Vite to 8, a major this tree has not taken | 91% | Update DOMPurify, hono, vite and vitest for security fixes |
| `94ab1ffe` | in (`7b2825d0`: `header:List-Unsubscribe:asURLs`, the form RFC 8621 gives an RFC 2369 header, and the angle-bracket parser goes) | 50% | Fetch List-Unsubscribe as URLs, the form RFC 8621 gives it |
| `b67889d5` | not taken (a CI job against real Stalwart; this repository's release pre-check is `check:ci`, and the live probes it owes are recorded on the ADRs) | 67% | CI: check the app's own requests against real Stalwart 0.16.27 and 1.0.0 |
| `7f98b994` | not taken (CI: upstream's fallback runners, where this repository runs GitHub Actions) | 0% | CI fallback: the Stalwart compatibility job on Gitea's own runners |
| `34d481bd` | not taken (`README.md` is this project's, and the Stalwart line it supports is stated there) | 100% | README: a Support section with the Stalwart versions ihasmail supports |

## Release `v2026.10.30-ge8e7e01`

`upstream/main` is at `e8e7e01` (`v2026.10.30-ge8e7e01`). From `ba68b4f1` it
carries two work commits, the rest being pull-request merges. Each row records
where the reading stands, and a decision moves the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `590edd50` | already ours — the calendar read has kept `recurrenceOverrides` apart from the `utcStart`/`utcEnd` pair since the property lists were split (`EVENT_PROPS` / `SERIES_PROPS`, `web/src/store/calendar/shared.ts`), and the FileNode wire names are translated at the client's one boundary (`server/src/shared/filenode.ts`), assumed 1.0 rather than probed per session because 1.0 is this product's floor | 93% | Stalwart 1.0: load calendars, and keep settings and Files working |
| `42bbe344` | not taken (`README.md` is this project's, and the Stalwart line it supports is stated there) | — | README: Stalwart 1.0 needs ihasmail v2026.10.30 or newer |

## Release `v2026.11.19-gd6528ac`

`upstream/main` is at `d6528ac` (`v2026.11.19`). From `e8e7e01` it carries four
work commits, the rest being pull-request merges. Each row records where the
reading stands, and a decision moves the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `3ad9e2e9` | in (adapted: both relay paths answer the browser at once — headers and a comment — and stream the mail server's bytes as they arrive, ending the stream if it fails; the raw path writes its own headers before the first ping) | — | Push relay: answer the browser before Stalwart does |
| `3661e0fd` | in (adapted: the first event — a ping or a state change — is what proves a stream, so the dot and the reconnect catch-up wait for it; fan-out sends that ping when a tab joins, and a relayed tab gets the mail server's own) | — | Live-updates dot: connected only once an event arrives |
| `759a9a7b` | in (adapted: the search slice on this tree's split calendar store, our date helpers and the same whole-word rule; the mock honours text, sort and limit, and the calendar's `(untitled)` and `All day` go through the catalogue) | — | Calendar: search events from the search bar |
| `848c3a5c` | not taken (CI: GitHub Actions here) | — | ci: bump discourse-release |

## Release `v2026.11.25-gfc2c4a5`

`upstream/main` is at `fc2c4a5` (`v2026.11.25`). From `d6528ac` it carries two
work commits, the rest being pull-request merges. Each row records where the
reading stands, and a decision moves the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `1a95c4f9` | not taken — CI / image metadata: the OCI labels and the revision build-arg come from upstream's own release workflows, while this image is built and published by this repository's workflows | — | image: OCI labels (title, description, licence, source, version, revision) |
| `e18e09ea` | not taken — reorders the OCI labels above, which this tree does not carry | — | image: labels last in the final stage, so they never cost a cached layer |

## Release `v2026.12.3-g852306b`

`upstream/main` is at `852306b4` (`v2026.12.3-g852306b`). From `fc2c4a5` it
carries two work commits, the rest being pull-request merges. Each row records
where the reading stands, and a decision moves the row.

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `f29447f2` | in (adapted: Gilbert's filter script keeps its own `gilbert` name and the twelve catalogues; the server script's include is optional and first, `managed` on 1.2 and `vacation` on 1.0 only while out of office is on; saving out of office keeps the filters on and the Filters page offers one-click recovery when the server's script took over) | — | Out of office and filters keep each other on |
| `6fc61f30` | CI / infra — not taken (GitHub Actions here) | — | ci: test against Stalwart 1.2.2 too |

`upstream/main` has since moved past the release with two work commits:

| upstream | disposition | overlap | subject |
|---|---|---|---|
| `866c449f` | in (adapted to this tree's `data-gilbert-keep` / `data-gilbert-in-keep` marks and `gilbert-email-root`) | — | Forced theme: drop the sender's inline !important on colors it replaces |
| `34d7a059` | process — not taken (upstream's own sunset notice, README, security and contribution files, and release workflow; this tree's files are its own) | — | ihasmail ends on 7 January 2027 |

## Keeping it current

A merge or a hand-take appends its row in the same change that lands the code
(or records the sha in its message and lets the table be rebuilt). A row is
never edited to say what it used to be: the disposition moves with the code, and
git holds the version before it.
