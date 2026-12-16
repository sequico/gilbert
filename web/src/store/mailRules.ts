import { STALWART_REGISTRY } from "@gilbert/shared/capabilities";
import { errorMessage } from "@gilbert/shared/errors";
import { create } from "zustand";
import { client, JmapMethodError, setErrorMessage } from "@/jmap/client";
import type { GetResponse, Id, SetResponse } from "@/jmap/types";
import {
  type MailRule,
  mailRuleOf,
  mailRuleWire,
  type SenderEntry,
} from "@/lib/mailRule";
import { useSession } from "./session";

export type SenderListKind = "BlockedSender" | "SafeSender";

interface MailRulesState {
  accountId: Id | null;
  /** Whether the availability probe has settled, so the UI can pick its tab safely. */
  probed: boolean;
  available: boolean;
  loading: boolean;
  error: string | null;
  rules: MailRule[];
  blocked: SenderEntry[];
  safe: SenderEntry[];
  init(): Promise<void>;
  load(): Promise<void>;
  createRule(rule: MailRule): Promise<void>;
  updateRule(rule: MailRule): Promise<void>;
  setEnabled(id: Id, enabled: boolean): Promise<void>;
  reorder(ids: Id[]): Promise<void>;
  destroyRule(id: Id): Promise<void>;
  addSender(kind: SenderListKind, address: string): Promise<void>;
  removeSender(kind: SenderListKind, id: Id): Promise<void>;
}

const sortRules = (rules: MailRule[]): MailRule[] =>
  [...rules].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

export const useMailRules = create<MailRulesState>((set, get) => ({
  accountId: null,
  probed: false,
  available: false,
  loading: false,
  error: null,
  rules: [],
  blocked: [],
  safe: [],

  async init() {
    const accountId = useSession.getState().ownAccountFor(STALWART_REGISTRY);
    if (!accountId || !client.hasCapabilityAnywhere(STALWART_REGISTRY)) {
      set({
        accountId,
        probed: true,
        available: false,
        loading: false,
        error: null,
        rules: [],
        blocked: [],
        safe: [],
      });
      return;
    }
    if (get().accountId !== accountId)
      set({
        accountId,
        probed: false,
        available: false,
        loading: false,
        error: null,
        rules: [],
        blocked: [],
        safe: [],
      });
    else set({ accountId });
    await get().load();
  },

  async load() {
    const accountId = get().accountId;
    if (!accountId) return;
    set({ loading: true });
    try {
      const [r, b, s] = await Promise.all([
        client.call<GetResponse<MailRule>>("x:MailRule/get", { accountId, ids: null }),
        client.call<GetResponse<SenderEntry>>("x:BlockedSender/get", {
          accountId,
          ids: null,
        }),
        client.call<GetResponse<SenderEntry>>("x:SafeSender/get", {
          accountId,
          ids: null,
        }),
      ]);
      if (get().accountId !== accountId) return;
      set({
        probed: true,
        available: true,
        loading: false,
        error: null,
        rules: sortRules(r.list.map(mailRuleOf)),
        blocked: b.list ?? [],
        safe: s.list ?? [],
      });
    } catch (err) {
      if (get().accountId !== accountId) return;
      const type = err instanceof JmapMethodError ? err.type : "";
      /*
       * Stalwart 1.0 has no `x:MailRule` object: the method is not one the
       * server knows, and the surface simply does not exist there. Any other
       * refusal (a missing permission, a server fault) is shown instead of
       * hiding the tab, because the account may still be able to use it.
       */
      const absent =
        type === "unknownMethod" ||
        type === "unknownCapability" ||
        type === "invalidArguments";
      set({
        probed: true,
        available: !absent,
        loading: false,
        error: absent ? null : errorMessage(err),
        rules: absent ? [] : get().rules,
      });
    }
  },

  async createRule(rule) {
    const accountId = get().accountId;
    if (!accountId) return;
    const position = get().rules.reduce((max, r) => Math.max(max, r.position), -1) + 1;
    const res = await client.call<SetResponse>("x:MailRule/set", {
      accountId,
      create: { r: { ...mailRuleWire(rule), position } },
    });
    const err = res.notCreated?.r;
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },

  async updateRule(rule) {
    const accountId = get().accountId;
    if (!accountId) return;
    const res = await client.call<SetResponse>("x:MailRule/set", {
      accountId,
      update: { [rule.id]: mailRuleWire(rule) },
    });
    const err = res.notUpdated?.[rule.id];
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },

  async setEnabled(id, enabled) {
    const accountId = get().accountId;
    if (!accountId) return;
    const res = await client.call<SetResponse>("x:MailRule/set", {
      accountId,
      update: { [id]: { isEnabled: enabled } },
    });
    const err = res.notUpdated?.[id];
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },

  async reorder(ids) {
    const accountId = get().accountId;
    if (!accountId) return;
    const byId = new Map<string, MailRule>(get().rules.map((r) => [r.id, r]));
    const update: Record<string, Record<string, unknown>> = {};
    ids.forEach((id, position) => {
      const rule = byId.get(id);
      if (rule && rule.position !== position) update[id] = { position };
    });
    if (!Object.keys(update).length) return;
    const res = await client.call<SetResponse>("x:MailRule/set", { accountId, update });
    for (const [id, err] of Object.entries(res.notUpdated ?? {})) {
      if (update[id]) throw new Error(setErrorMessage(err));
    }
    await get().load();
  },

  async destroyRule(id) {
    const accountId = get().accountId;
    if (!accountId) return;
    const res = await client.call<SetResponse>("x:MailRule/set", {
      accountId,
      destroy: [id],
    });
    const err = res.notDestroyed?.[id];
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },

  async addSender(kind, address) {
    const accountId = get().accountId;
    if (!accountId) return;
    const res = await client.call<SetResponse>(`x:${kind}/set`, {
      accountId,
      create: { s: { address: address.trim() } },
    });
    const err = res.notCreated?.s;
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },

  async removeSender(kind, id) {
    const accountId = get().accountId;
    if (!accountId) return;
    const res = await client.call<SetResponse>(`x:${kind}/set`, {
      accountId,
      destroy: [id],
    });
    const err = res.notDestroyed?.[id];
    if (err) throw new Error(setErrorMessage(err));
    await get().load();
  },
}));

useSession.subscribe((s, prev) => {
  if (s.status === "authenticated" || prev.status !== "authenticated") return;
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
