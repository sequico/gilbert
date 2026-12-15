import { errorMessage } from "@gilbert/shared/errors";
import { CAP, client, setErrorMessage } from "@/jmap/client";
import type { Email, EmailAddress, Id, SetResponse } from "@/jmap/types";
import { sameAddress } from "@/lib/address";
import { appNameFor } from "@/lib/brand";
import { uid } from "@/lib/format";
import { buildMdn, MDN_SENT_KEYWORD, mdnDecision } from "@/lib/mdn";
import { APP_VERSION } from "@/lib/version";
import { useMail } from "./mail";
import { useSession } from "./session";

/**
 * Send the read receipt the sender asked for.
 *
 * On a server that advertises RFC 9007 (`urn:ietf:params:jmap:mdn`, Stalwart
 * 1.2+) the server builds and queues the report from `MDN/send` and sets
 * `$mdnsent` on success. On an older server Gilbert builds the multipart/report
 * itself and posts it the long way round: upload, import, submit.
 *
 * Never call this without the user having chosen it for this message --
 * `mdnDecision` says whether it may even be offered.
 */
export async function sendReadReceipt(email: Email): Promise<void> {
  const mail = useMail.getState();
  const accountId = mail.accountId;
  if (!accountId) throw new Error("Not signed in");

  const decision = mdnDecision(email, mail.roleId("sent"));
  if (!decision.offer || !decision.to)
    throw new Error("No read receipt is due for this message");

  /*
   * Claimed before anything leaves the process. Two concurrent calls — a
   * re-mount, a second tab — each upload and import a receipt if the check
   * sits after those effects, and the loser then leaves an unsent receipt
   * filed as sent. One guard per message, here, where the effect is.
   */
  if (sendingReceipts.has(email.id))
    throw new Error("A read receipt for this message is already on its way");
  sendingReceipts.add(email.id);
  try {
    // Answer as whichever identity the message was addressed to, so the receipt
    // comes from the address the sender wrote to rather than a default that may
    // be a different persona entirely.
    const addressed = [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])];
    const identity =
      mail.identities.find((i) => addressed.some((a) => sameAddress(a.email, i.email))) ??
      mail.identities[0];
    if (!identity) throw new Error("No sending identity available");

    const from: EmailAddress = { name: identity.name || null, email: identity.email };
    const host = window.location.hostname || "localhost";
    // The instance's own name and this build's version, both from their one
    // source: a receipt that says "Gilbert 2.0" hardcoded names a product and a
    // version this deployment may not be.
    const appName = appNameFor(useSession.getState().session);
    const reportingUa = `${host}; ${appName} ${APP_VERSION}`;
    if (
      client.hasCapability(CAP.mdn) ||
      client.accountHasCapability(accountId, CAP.mdn)
    ) {
      const res = await client.call<{
        sent?: Record<string, unknown>;
        notSent?: Record<string, { type: string; description?: string }>;
      }>("MDN/send", {
        accountId,
        identityId: identity.id,
        send: {
          m: {
            forEmailId: email.id,
            reportingUA: reportingUa,
            disposition: {
              actionMode: "manual-action",
              sendingMode: "mdn-sent-manually",
              type: "displayed",
            },
          },
        },
        // RFC 9007 requires the client to ask for `$mdnsent` on success, and
        // Stalwart refuses the call without it. The server applies the patch
        // only after the report is queued, so a failed send leaves the message
        // offerable rather than marked.
        onSuccessUpdateEmail: { "#m": { [`keywords/${MDN_SENT_KEYWORD}`]: true } },
      });
      const refused = res.notSent?.m;
      if (refused) throw new Error(setErrorMessage(refused));
      if (!res.sent) throw new Error("The server would not accept the receipt");
      markSent(email.id);
      void mail.loadMailboxes();
      return;
    }
    const mime = buildMdn({
      email,
      from,
      to: decision.to,
      finalRecipient: identity.email,
      reportingUa,
      now: new Date(),
      boundary: `==gilbert-${uid("b")}==`,
      messageId: `<${uid("mdn")}.${Date.now()}@${host}>`,
    });

    const blob = new Blob([mime], { type: "message/rfc822" });
    const uploaded = await client.upload(accountId, blob, { type: "message/rfc822" });

    // It has to live somewhere to be submitted; Sent is where it honestly
    // belongs, and Archive is the one other honest home. Inbox is deliberately
    // not among them: a receipt filed there reads as mail the reader received.
    const sentId = mail.roleId("sent") ?? mail.roleId("archive");
    if (!sentId) throw new Error("No folder to file the receipt in");
    const mdnId = await mail.importEml(uploaded.blobId, sentId, { $seen: true });
    if (!mdnId) throw new Error("The server would not accept the receipt");

    /*
     * The receipt is filed before anything is submitted, so every failure past
     * this point has to take it back out: an unsent receipt left in Sent looks
     * exactly like one that went.
     */
    const discardReceipt = () => {
      void client.call("Email/set", { accountId, destroy: [mdnId] });
    };

    /*
     * The submission is the receipt: no response at all means it did not go.
     *
     * Every failure from here clears the mark again, because the mark is the
     * record that a receipt exists -- and none does. Undoing it is best-effort
     * by nature (the server may be the reason we are here), so a clearing that
     * also fails is reported rather than swallowed: the message is then marked
     * with no receipt behind it, which is the safe direction to err in and the
     * reader is told which one they are in.
     */
    const didNotGo = async (detail: string): Promise<never> => {
      discardReceipt();
      let cleared = true;
      try {
        await clearDecision(accountId, email.id);
      } catch {
        cleared = false;
      }
      throw new Error(
        cleared
          ? detail
          : `${detail} — and this message is still marked as answered, so it will not offer the receipt again`,
      );
    };

    /*
     * **The record goes down before the receipt leaves.** `$mdnsent` is what
     * stops a later look -- or another client entirely -- from offering the same
     * receipt again, so writing it is the decision, and the submission is the
     * effect. The other order is what sends a receipt more than once: a flaky
     * connection fails the mark after the submission has already gone, the
     * message stays offerable, and every further look offers it again -- one
     * confirmation to the sender per attempt.
     *
     * The mark is idempotent and harmless on its own: a keyword set twice is the
     * same keyword. So the failure this order introduces -- marked, and the
     * receipt did not go -- is the one that can be repaired, and it is repaired
     * below rather than left as a claim.
     */
    try {
      await markDecision(accountId, email.id);
    } catch (err) {
      // The mark was refused, so no submission will be made for this receipt:
      // it is taken back out rather than left in Sent.
      discardReceipt();
      throw err;
    }

    let res: Map<string, Record<string, unknown>[]>;
    try {
      res = await client.chain(
        [
          [
            "EmailSubmission/set",
            {
              accountId,
              create: {
                s: {
                  identityId: identity.id,
                  emailId: mdnId,
                  envelope: {
                    mailFrom: { email: identity.email },
                    rcptTo: [{ email: decision.to.email }],
                  },
                },
              },
            },
            "s",
          ],
        ],
        { allowErrors: true },
      );
    } catch (err) {
      // The submission never answered: nothing will send the receipt, so it is
      // taken back out and the mark cleared.
      return didNotGo(errorMessage(err));
    }

    const sub = res.get("s")?.[0] as unknown as
      | (SetResponse & { __error?: { type: string; description?: string } })
      | undefined;
    if (!sub) return didNotGo("The server would not accept the receipt");
    if (sub.__error) return didNotGo(setErrorMessage(sub.__error));
    if (sub.notCreated?.s) return didNotGo(setErrorMessage(sub.notCreated.s));

    markSent(email.id);
    void mail.loadMailboxes();
  } finally {
    sendingReceipts.delete(email.id);
  }
}

/**
 * A receipt is being sent for this message right now.
 *
 * The banner's own button is disabled while it works, but that state is the
 * view's and a re-mount loses it: navigating away and back, or opening the
 * message in a second tab, would otherwise start a second submission for a
 * message the first one has not finished with. One guard per message, here,
 * where the effect is.
 */
const sendingReceipts = new Set<Id>();

/** Write the keyword that records the decision, before the receipt leaves. */
async function markDecision(accountId: Id, emailId: Id): Promise<void> {
  const res = await client.call<SetResponse>("Email/set", {
    accountId,
    update: { [emailId]: { [`keywords/${MDN_SENT_KEYWORD}`]: true } },
  });
  const err = res.notUpdated?.[emailId];
  if (err) throw new Error(setErrorMessage(err));
  // Locally too, so a second look inside this session does not offer it while
  // the server read catches up.
  markSent(emailId);
}

/** Take the decision back: no receipt exists, so the message says none does. */
async function clearDecision(accountId: Id, emailId: Id): Promise<void> {
  const res = await client.call<SetResponse>("Email/set", {
    accountId,
    update: { [emailId]: { [`keywords/${MDN_SENT_KEYWORD}`]: null } },
  });
  const err = res.notUpdated?.[emailId];
  if (err) throw new Error(setErrorMessage(err));
  useMail.setState((s) => {
    const cur = s.emails[emailId];
    if (!cur) return {};
    const keywords = { ...cur.keywords };
    delete keywords[MDN_SENT_KEYWORD];
    return { emails: { ...s.emails, [emailId]: { ...cur, keywords } } };
  });
}

/** Reflect the keyword locally so the banner goes at once. */
function markSent(emailId: Id): void {
  useMail.setState((s) => {
    const cur = s.emails[emailId];
    if (!cur) return {};
    return {
      emails: {
        ...s.emails,
        [emailId]: { ...cur, keywords: { ...cur.keywords, [MDN_SENT_KEYWORD]: true } },
      },
    };
  });
}
