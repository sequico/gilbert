#!/usr/bin/env node
/**
 * Remove one named folder from the `gilbert` app folder of every group account
 * a member's session reaches.
 *
 * Some client-only features live in documents under the group's own app folder.
 * When a feature is retired, its documents are not removed by deleting the code:
 * this one-time script finds the named folder under each group's `gilbert` app
 * folder and destroys it with its children. It prints what it finds and changes
 * nothing unless `--delete` is given.
 *
 * The credential has to be a member of the group accounts to clean, because a
 * group account is reached by membership: the script walks the non-personal,
 * address-named accounts the session lists and skips the rest. Run it with a
 * member's credential for each set of groups, or with the Master credential when
 * the Master belongs to them. Ordinary app-folder documents, cards and KB pages
 * outside the named folder are left untouched.
 *
 * Usage:
 *
 *   STALWART_URL=https://mail.example.com \
 *   GILBERT_CLEANUP_ADDRESS=someone@example.com \
 *   GILBERT_CLEANUP_PASSWORD='…' \
 *   [GILBERT_CLEANUP_GROUP='team@example.com,other@example.com'] \
 *   node scripts/cleanup-group-folder.mjs --folder <name> [--delete]
 *
 * GILBERT_CLEANUP_ADDRESS/PASSWORD fall back to GILBERT_AGENT_ADDRESS/PASSWORD.
 * Without --delete the run is a dry-run; with --delete it destroys the matching
 * folder (and everything under it) from each selected group.
 */

import {
  basic,
  session as readSession,
  requireProbeEnvironment,
} from "./lib/probeKit.mjs";

const CORE_CAP = "urn:ietf:params:jmap:core";
const FILENODE_CAP = "urn:ietf:params:jmap:filenode";
const APP_FOLDER = "gilbert";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const base = (process.env.STALWART_URL ?? "").replace(/\/+$/, "");
const address =
  process.env.GILBERT_CLEANUP_ADDRESS ?? process.env.GILBERT_AGENT_ADDRESS ?? "";
const password =
  process.env.GILBERT_CLEANUP_PASSWORD ?? process.env.GILBERT_AGENT_PASSWORD ?? "";
const folder = value("--folder") ?? "";
const onlyGroups = (process.env.GILBERT_CLEANUP_GROUP ?? "")
  .split(",")
  .map((one) => one.trim().toLowerCase())
  .filter(Boolean);
const remove = flag("--delete");

requireProbeEnvironment(
  [base, address, password, folder],
  [
    "This cleanup asks a real server, so it needs:",
    "  STALWART_URL                 the instance, e.g. https://mail.example.com",
    "  GILBERT_CLEANUP_ADDRESS      a member of the groups to clean (or GILBERT_AGENT_ADDRESS)",
    "  GILBERT_CLEANUP_PASSWORD     its password (or GILBERT_AGENT_PASSWORD)",
    "  --folder <name>              the app-folder folder to remove",
    "",
    "Optional: GILBERT_CLEANUP_GROUP (comma-separated addresses), --delete.",
    "Without --delete it only reports what it would remove.",
  ],
);

if (folder === APP_FOLDER || folder.includes("/") || folder.trim() !== folder) {
  console.error(
    `Refusing --folder "${folder}": name one folder directly inside ${APP_FOLDER}.`,
  );
  process.exit(2);
}

const sessionUrl = process.env.GILBERT_PROBE_SESSION_URL || `${base}/.well-known/jmap`;
const authorization = basic(address, password);
const opened = await readSession(sessionUrl, authorization);
const apiUrl = String(opened.apiUrl ?? `${base}/jmap`);
const maxObjects =
  Number(opened.capabilities?.[CORE_CAP]?.maxObjectsInGet) > 0
    ? Number(opened.capabilities[CORE_CAP].maxObjectsInGet)
    : 100;

async function jmap(methodCalls) {
  const res = await fetch(apiUrl, {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      using: [CORE_CAP, FILENODE_CAP],
      methodCalls,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(
      `JMAP answered HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`,
    );
  return body.methodResponses ?? [];
}

const answer = (responses, id) =>
  responses.find((entry) => entry?.[2] === id) ?? [
    "error",
    { type: "missingResponse" },
    id,
  ];

const kindOf = (node) => {
  const value = node?.["@type"] ?? node?.nodeType;
  return typeof value === "string" ? value.toLowerCase() : "";
};

async function childrenOf(accountId, parentId) {
  const filter = parentId ? { parentId } : { isTopLevel: true };
  const out = [];
  for (let position = 0; ; ) {
    const listed = await jmap([
      ["FileNode/query", { accountId, filter, position, limit: maxObjects }, "q"],
    ]);
    const [name, payload] = answer(listed, "q");
    if (name === "error")
      throw new Error(`FileNode/query failed: ${payload?.type ?? "error"}`);
    const ids = Array.isArray(payload?.ids) ? payload.ids : [];
    if (ids.length === 0) break;
    for (let at = 0; at < ids.length; at += maxObjects) {
      const batch = ids.slice(at, at + maxObjects);
      const got = await jmap([
        [
          "FileNode/get",
          {
            accountId,
            ids: batch,
            properties: ["id", "name", "parentId", "@type"],
          },
          "g",
        ],
      ]);
      const [gotName, gotPayload] = answer(got, "g");
      if (gotName === "error")
        throw new Error(`FileNode/get failed: ${gotPayload?.type ?? "error"}`);
      out.push(...(Array.isArray(gotPayload?.list) ? gotPayload.list : []));
    }
    if (ids.length < maxObjects) break;
    position += ids.length;
  }
  return out;
}

const groups = Object.entries(opened.accounts ?? {})
  .filter(([, account]) => {
    if (account?.isPersonal !== false) return false;
    if (typeof account?.name !== "string" || account.name.indexOf("@") <= 0) return false;
    if (!onlyGroups.length) return true;
    return onlyGroups.includes(account.name.trim().toLowerCase());
  })
  .map(([accountId, account]) => ({ accountId, name: String(account.name) }));

if (!groups.length) {
  console.log("No group account matches this session and filter; nothing to do.");
  process.exit(0);
}

let found = 0;
let removed = 0;
let failed = 0;

for (const group of groups) {
  try {
    const top = await childrenOf(group.accountId, null);
    const appFolders = top.filter(
      (node) => node.name === APP_FOLDER && kindOf(node) === "directory",
    );
    for (const appFolder of appFolders) {
      const nodes = await childrenOf(group.accountId, String(appFolder.id));
      const targets = nodes.filter(
        (node) => node.name === folder && kindOf(node) === "directory",
      );
      for (const target of targets) {
        found += 1;
        console.log(
          `${remove ? "removing" : "would remove"}: ${group.name} (${group.accountId}) — ${APP_FOLDER}/${folder} [${target.id}]`,
        );
        if (!remove) continue;
        const result = await jmap([
          [
            "FileNode/set",
            {
              accountId: group.accountId,
              destroy: [String(target.id)],
              onDestroyRemoveChildren: true,
            },
            "d",
          ],
        ]);
        const [setName, setPayload] = answer(result, "d");
        const refused = setPayload?.notDestroyed?.[String(target.id)];
        if (setName === "error" || refused) {
          failed += 1;
          console.error(
            `  failed: ${refused?.description ?? setPayload?.description ?? setName}`,
          );
        } else {
          removed += 1;
        }
      }
    }
  } catch (err) {
    failed += 1;
    console.error(`${group.name} (${group.accountId}): ${err.message}`);
  }
}

console.log(
  `\n${found} folder(s) found across ${groups.length} group account(s), ${removed} removed${failed ? `, ${failed} failed` : ""}.`,
);
if (failed) process.exit(1);
if (!remove && found) {
  console.log("Dry run: pass --delete to remove the folders above.");
}
