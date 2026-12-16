// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { client } from "@/jmap/client";
import { newMailRule } from "@/lib/mailRule";
import { useMailRules } from "@/store/mailRules";

const rule = () => ({ ...newMailRule("inbox"), id: "r1", position: 0 });

afterEach(() => {
  vi.restoreAllMocks();
  useMailRules.setState({
    accountId: null,
    probed: false,
    available: false,
    loading: false,
    error: null,
    rules: [],
    blocked: [],
    safe: [],
  });
});

describe("the native mail rules store", () => {
  it("creates a rule through x:MailRule/set and reloads", async () => {
    useMailRules.setState({ accountId: "a1", available: true });
    const call = vi.spyOn(client, "call").mockImplementation((async (method: string) => {
      if (method === "x:MailRule/get")
        return {
          accountId: "a1",
          state: "2",
          list: [{ ...rule(), id: "r1", conditions: {}, actions: {} }],
          notFound: [],
        };
      if (method === "x:BlockedSender/get" || method === "x:SafeSender/get")
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      return { created: { r: { id: "r1" } } };
    }) as never);

    await useMailRules.getState().createRule(rule());
    expect(call).toHaveBeenCalledWith(
      "x:MailRule/set",
      expect.objectContaining({
        accountId: "a1",
        create: { r: expect.objectContaining({ name: rule().name }) },
      }),
    );
    expect(useMailRules.getState().rules.map((r) => r.id)).toEqual(["r1"]);
  });

  it("puts a new rule after the highest existing position", async () => {
    useMailRules.setState({
      accountId: "a1",
      available: true,
      rules: [
        { ...rule(), id: "a", position: 1 },
        { ...rule(), id: "b", position: 2 },
      ],
    });
    const call = vi.spyOn(client, "call").mockImplementation((async (method: string) => {
      if (method === "x:MailRule/get")
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      if (method === "x:BlockedSender/get" || method === "x:SafeSender/get")
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      return { created: { r: { id: "r1" } } };
    }) as never);
    await useMailRules.getState().createRule(rule());
    expect(call).toHaveBeenCalledWith(
      "x:MailRule/set",
      expect.objectContaining({
        accountId: "a1",
        create: { r: expect.objectContaining({ position: 3 }) },
      }),
    );
  });

  it("reorders by sending position patches", async () => {
    useMailRules.setState({
      accountId: "a1",
      available: true,
      rules: [
        { ...rule(), id: "a" },
        { ...rule(), id: "b", position: 1 },
      ],
    });
    const call = vi.spyOn(client, "call").mockImplementation((async (method: string) => {
      if (method === "x:MailRule/get")
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      if (method === "x:BlockedSender/get" || method === "x:SafeSender/get")
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      return { updated: { a: null, b: null } };
    }) as never);
    await useMailRules.getState().reorder(["b", "a"]);
    expect(call).toHaveBeenCalledWith(
      "x:MailRule/set",
      expect.objectContaining({
        accountId: "a1",
        update: { a: { position: 1 }, b: { position: 0 } },
      }),
    );
  });

  it("adds and removes a blocked sender", async () => {
    useMailRules.setState({ accountId: "a1", available: true });
    const call = vi.spyOn(client, "call").mockImplementation((async (method: string) => {
      if (
        method === "x:MailRule/get" ||
        method === "x:BlockedSender/get" ||
        method === "x:SafeSender/get"
      )
        return { accountId: "a1", state: "1", list: [], notFound: [] };
      return { created: {} };
    }) as never);
    await useMailRules.getState().addSender("BlockedSender", " spam@example.com ");
    expect(call).toHaveBeenCalledWith(
      "x:BlockedSender/set",
      expect.objectContaining({
        accountId: "a1",
        create: { s: { address: "spam@example.com" } },
      }),
    );
    await useMailRules.getState().removeSender("BlockedSender", "b1");
    expect(call).toHaveBeenCalledWith("x:BlockedSender/set", {
      accountId: "a1",
      destroy: ["b1"],
    });
  });
});
