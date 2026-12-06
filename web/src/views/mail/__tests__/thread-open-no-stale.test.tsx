import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { client } from "@/jmap/client";
import type { Email } from "@/jmap/types";
import { useMail } from "@/store/mail";
import type { ListActions } from "../MessageList";
import { ThreadView } from "../ThreadView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
window.matchMedia = ((q: string) => ({
  matches: false,
  media: q,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia;

/*
 * Opening a conversation draws that conversation.
 *
 * The pane must not keep the previous one on screen until the new one arrives:
 * a long conversation -- whose bodies take the server a moment -- would be
 * announced under the subject the reader had just asked for while somebody
 * else's mail was in it. Nothing of another conversation may appear, however
 * long this one takes: a conversation that is not here yet is a wait, and the
 * wait says so.
 */

const message = (id: string, threadId: string, preview: string): Email =>
  ({
    id,
    threadId,
    subject: `Subject of ${id}`,
    preview,
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: "Ann", email: "ann@example.com" }],
    to: [{ name: "Me", email: "me@example.org" }],
    receivedAt: "2026-10-01T10:00:00Z",
    size: 10,
    blobId: `b-${id}`,
    htmlBody: [],
    textBody: [{ partId: "1", type: "text/plain" }],
    bodyValues: { "1": { value: "hi", isEncodingProblem: false, isTruncated: false } },
    attachments: [],
  }) as unknown as Email;

const threads = {
  tOld: { id: "tOld", emailIds: ["old1"] },
  tNew: { id: "tNew", emailIds: ["new1"] },
};
const messages: Record<string, Email> = {
  old1: message("old1", "tOld", "Subject of old1"),
  new1: message("new1", "tNew", "Subject of new1"),
};

describe("opening a conversation", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** Held closed so the second conversation stays on its way. */
  let door: Promise<void> | null = null;
  let openDoor: () => void = () => undefined;

  beforeEach(() => {
    door = null;
    vi.spyOn(client, "chain").mockImplementation((async (calls: unknown) => {
      const [first] = calls as [string, { ids: string[] }, string][];
      const threadId = first![1].ids[0]!;
      if (threadId === "tNew" && door) await door;
      const thread = threads[threadId as keyof typeof threads];
      return new Map([
        ["t", [{ list: [thread], state: "st1" }]],
        [
          "e",
          [
            {
              list: thread.emailIds.map((id) => messages[id]),
              state: "st2",
            },
          ],
        ],
      ]);
    }) as never);
    useMail.setState({
      accountId: "a1",
      emails: {},
      threads: {},
      fullIds: {},
      loadingThreads: {},
      mailboxes: { inbox: { id: "inbox", name: "Inbox", role: "inbox" } } as never,
      markRead: (async () => undefined) as never,
      roleId: (() => null) as never,
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  const show = async (threadId: string) => {
    await act(async () => {
      root.render(
        <ThreadView
          threadId={threadId}
          mailboxId={null}
          messageId={null}
          actions={{} as unknown as ListActions}
          onBack={() => undefined}
          onNavigate={() => undefined}
          hasPrev={false}
          hasNext={false}
        />,
      );
    });
  };

  it("never draws the conversation the reader left behind while it loads", async () => {
    await show("tOld");
    expect(host.textContent).toContain("Subject of old1");

    const gate = new Promise<void>((resolve) => {
      openDoor = resolve;
    });
    door = gate;

    await show("tNew");
    expect(useMail.getState().loadingThreads.tNew).toBe(true);
    expect(host.textContent).not.toContain("Subject of old1");
    expect(host.textContent).toContain("Loading conversation…");

    await act(async () => {
      openDoor();
      await gate;
    });
    expect(host.textContent).toContain("Subject of new1");
    expect(host.textContent).not.toContain("Subject of old1");
    expect(host.textContent).not.toContain("Loading conversation…");
  });
});
