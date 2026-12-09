import { UNREACHABLE } from "@gilbert/shared/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAP } from "@/jmap/client";
import type { JmapSession } from "@/jmap/types";
import { useSession } from "@/store/session";

/**
 * The session probe must not be duplicated. The App mounts its bootstrap
 * effect once, but React's StrictMode (dev) mounts, unmounts and remounts it,
 * so two calls race out of the same first paint -- and every extra call is an
 * extra 401 on an anonymous load, logged by the browser as a console error.
 * Two callers that want the same answer share one request; the latch drops
 * once the answer lands so a later, genuinely new probe still happens.
 */

const SESSION = () =>
  ({
    capabilities: {
      [CAP.core]: { maxObjectsInGet: 500, maxObjectsInSet: 500 },
      [CAP.mail]: {},
    },
    accounts: {
      a1: {
        name: "me@example.com",
        isPersonal: true,
        isReadOnly: false,
        accountCapabilities: { [CAP.mail]: {} },
      },
    },
    primaryAccounts: { [CAP.mail]: "a1" },
    state: "s1",
    /* A trusted device skips the idle-logout timer this test does not want. */
    gilbert: { remember: true },
  }) as unknown as JmapSession;

function stubServer() {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(String(url));
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true, status: 200, json: async () => SESSION() } as Response;
    }),
  );
  return calls;
}

beforeEach(() => {
  useSession.setState({
    status: "loading",
    session: null,
    accountId: null,
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("session bootstrap", () => {
  it("two concurrent bootstraps share one session probe", async () => {
    const calls = stubServer();
    const boot = useSession.getState().bootstrap;
    await Promise.all([boot(), boot()]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/api/auth/session");
    expect(useSession.getState().status).toBe("authenticated");
  });

  it("a later bootstrap probes again once the first landed", async () => {
    const calls = stubServer();
    const boot = useSession.getState().bootstrap;
    await boot();
    expect(calls).toHaveLength(1);
    await boot();
    expect(calls).toHaveLength(2);
  });

  /*
   * A restart is not a sign-out.
   *
   * The probe failing with a network error means the request never reached the
   * server -- a deploy, a reboot, a host coming back. The cookie may be
   * perfectly valid, and sending a signed-in person to the login form, with
   * nothing on it to clear the message, is a wait dressed as a refusal. The
   * boot keeps its spinner, says what happened, and probes again by itself.
   */
  it("waits out a server that is not there, and signs in when it answers", async () => {
    vi.useFakeTimers();
    try {
      let up = false;
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push(String(url));
          if (!up) throw new TypeError("Failed to fetch");
          return { ok: true, status: 200, json: async () => SESSION() } as Response;
        }),
      );

      await useSession.getState().bootstrap();
      expect(calls).toHaveLength(1);
      expect(useSession.getState().status).toBe("loading");
      expect(useSession.getState().error).toBe(UNREACHABLE);

      up = true;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toHaveLength(2);
      expect(useSession.getState().status).toBe("authenticated");
      expect(useSession.getState().error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a 401 is the server answering, and makes the client anonymous", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: false,
            status: 401,
            json: async () => ({ error: "unauthenticated" }),
          }) as Response,
      ),
    );
    await useSession.getState().bootstrap();
    expect(useSession.getState().status).toBe("anonymous");
    expect(useSession.getState().error).toBeNull();
  });
});
