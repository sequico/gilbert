/**
 * The account's ContactCard state, the compare-and-set token both Global
 * contacts and Outbound's card index use.
 *
 * `ContactCard/get` with an empty id list answers no cards and only the state.
 * That a real server answers a `state` for `ids: []` rather than refusing the
 * call is an assumption **owed its live probe**; the mock answers it, pinned
 * next to the simulation by `server/src/mock/contact-card-state.test.ts`.
 */
import { JMAP_CONTACTS, type JmapClient } from "./jmap.js";

export async function contactCardState(
  client: JmapClient,
  accountId: string,
): Promise<string> {
  const res = await client.call<{ state?: unknown }>(
    "ContactCard/get",
    { accountId, ids: [] },
    [JMAP_CONTACTS],
  );
  return typeof res.state === "string" ? res.state : "";
}
