/**
 * Native Stalwart mail rules (`x:MailRule`) and sender lists (`x:BlockedSender`,
 * `x:SafeSender`) — the shape the server keeps in its `managed` script.
 *
 * This is the wire vocabulary the native Rules surface edits. The Sieve script
 * codec in `sieve.ts` is a separate contract for a person's own script; both
 * live in Stalwart, and neither is converted into the other.
 */
import { t } from "@/lib/i18n";
import type { Id } from "@/jmap/types";

export type MailRuleAddressOperator = "is" | "contains" | "domain" | "matches";
export type MailRuleTextOperator = "contains" | "is" | "matches";
export type MailRuleImportanceLevel = "low" | "normal" | "high";
export type MailRuleSensitivityLevel = "normal" | "personal" | "private" | "confidential";
export type MailRuleMessageKind =
  | "meetingRequest"
  | "meetingResponse"
  | "meetingCancellation"
  | "nonDeliveryReport"
  | "readReceipt"
  | "automaticReply"
  | "signed"
  | "encrypted"
  | "automaticForward"
  | "voicemail";
export type MailRuleSentToMePlacement = "to" | "cc" | "toOrCc" | "notTo" | "onlyTo";

type FlagSet = Record<string, true>;

const SIMPLE_CONDITION_TYPES: readonly SimpleConditionType[] = [
  "HasAttachment",
  "MailingList",
  "PrivateEvent",
  "AnyKeyword",
  "Flagged",
  "IsAway",
];
type SimpleConditionType =
  | "HasAttachment"
  | "MailingList"
  | "PrivateEvent"
  | "AnyKeyword"
  | "Flagged"
  | "IsAway";

interface AddressCondition {
  operator: MailRuleAddressOperator;
  values: FlagSet;
}
interface TextCondition {
  operator: MailRuleTextOperator;
  values: FlagSet;
}

export type MailRuleCondition =
  | ({ "@type": "From" | "To" | "Cc" | "ToOrCc" | "RecipientAddress" } & AddressCondition)
  | ({
      "@type":
        | "Subject"
        | "Body"
        | "SubjectOrBody"
        | "AttachmentName"
        | "AttachmentType"
        | "RecipientDetail";
    } & TextCondition)
  | ({ "@type": "Header"; header: string } & TextCondition)
  | { "@type": "HeaderExists"; header: string }
  | { "@type": "SizeOver" | "SizeUnder"; kilobytes: number }
  | { "@type": "Importance"; level: MailRuleImportanceLevel }
  | { "@type": "Sensitivity"; level: MailRuleSensitivityLevel }
  | { "@type": "MessageType"; kind: MailRuleMessageKind }
  | { "@type": "SentToMe"; placement: MailRuleSentToMePlacement }
  | { "@type": "SpamScore"; percent: number }
  | { "@type": "ReceivedAfter" | "ReceivedBefore"; date: string }
  | { "@type": "Keyword"; keywords: FlagSet }
  | {
      "@type": "Schedule";
      slots: Array<{
        days: FlagSet;
        start: string;
        end: string;
      }>;
      timeZone?: string | null;
    }
  | { "@type": SimpleConditionType };

export interface MailRuleConditions {
  matchAll: MailRuleCondition[];
  matchAny: MailRuleCondition[];
  matchNone: MailRuleCondition[];
}

export interface MailRuleActions {
  addKeywords: FlagSet;
  removeKeywords: FlagSet;
  clearKeywords: boolean;
  setImportance?: MailRuleImportanceLevel | null;
  redirect?: { addresses: FlagSet; keepCopy: boolean } | null;
  reply?: {
    subject?: string | null;
    textBody: string;
    htmlBody?: string | null;
    days: number;
  } | null;
  copyTo: FlagSet;
  moveTo: FlagSet;
  discard: boolean;
  reject?: { reason: string } | null;
  stopProcessing: boolean;
}

export interface MailRule {
  id: Id;
  name: string;
  isEnabled: boolean;
  position: number;
  conditions: MailRuleConditions;
  actions: MailRuleActions;
}

export interface SenderEntry {
  id: Id;
  address: string;
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function flagSet(value: unknown): FlagSet {
  const out: FlagSet = {};
  for (const [key, v] of Object.entries(obj(value))) if (v === true || v === 1) out[key] = true;
  return out;
}

export function emptyActions(): MailRuleActions {
  return {
    addKeywords: {},
    removeKeywords: {},
    clearKeywords: false,
    setImportance: null,
    redirect: null,
    reply: null,
    copyTo: {},
    moveTo: {},
    discard: false,
    reject: null,
    stopProcessing: false,
  };
}

export function emptyConditions(): MailRuleConditions {
  return { matchAll: [], matchAny: [], matchNone: [] };
}

function splitList(record: unknown): string[] {
  return Object.keys(flagSet(record));
}

function parseCondition(raw: unknown): MailRuleCondition | null {
  const o = obj(raw);
  const type = o["@type"];
  if (typeof type !== "string") return null;
  if (
    ["From", "To", "Cc", "ToOrCc", "RecipientAddress"].includes(type)
  ) {
    return {
      "@type": type as "From" | "To" | "Cc" | "ToOrCc" | "RecipientAddress",
      operator: (typeof o.operator === "string" ? o.operator : "is") as MailRuleAddressOperator,
      values: flagSet(o.values),
    };
  }
  if (
    ["Subject", "Body", "SubjectOrBody", "AttachmentName", "AttachmentType", "RecipientDetail"].includes(
      type,
    )
  ) {
    return {
      "@type": type as
        | "Subject"
        | "Body"
        | "SubjectOrBody"
        | "AttachmentName"
        | "AttachmentType"
        | "RecipientDetail",
      operator: (typeof o.operator === "string" ? o.operator : "contains") as MailRuleTextOperator,
      values: flagSet(o.values),
    };
  }
  if (type === "Header")
    return {
      "@type": "Header",
      header: typeof o.header === "string" ? o.header : "",
      operator: (typeof o.operator === "string" ? o.operator : "contains") as MailRuleTextOperator,
      values: flagSet(o.values),
    };
  if (type === "HeaderExists")
    return { "@type": "HeaderExists", header: typeof o.header === "string" ? o.header : "" };
  if (type === "SizeOver" || type === "SizeUnder")
    return { "@type": type, kilobytes: Number(o.kilobytes ?? 1) };
  if (type === "Importance")
    return {
      "@type": "Importance",
      level: (typeof o.level === "string" ? o.level : "normal") as MailRuleImportanceLevel,
    };
  if (type === "Sensitivity")
    return {
      "@type": "Sensitivity",
      level: (typeof o.level === "string"
        ? o.level
        : "normal") as MailRuleSensitivityLevel,
    };
  if (type === "MessageType")
    return {
      "@type": "MessageType",
      kind: (typeof o.kind === "string" ? o.kind : "meetingRequest") as MailRuleMessageKind,
    };
  if (type === "SentToMe")
    return {
      "@type": "SentToMe",
      placement: (typeof o.placement === "string"
        ? o.placement
        : "to") as MailRuleSentToMePlacement,
    };
  if (type === "SpamScore")
    return { "@type": "SpamScore", percent: Number(o.percent ?? 0) };
  if (type === "ReceivedAfter" || type === "ReceivedBefore")
    return { "@type": type, date: typeof o.date === "string" ? o.date : "" };
  if (type === "Keyword") return { "@type": "Keyword", keywords: flagSet(o.keywords) };
  if (type === "Schedule")
    return {
      "@type": "Schedule",
      slots: Array.isArray(o.slots)
        ? (o.slots as unknown[]).map((s) => {
            const slot = obj(s);
            return {
              days: flagSet(slot.days),
              start: typeof slot.start === "string" ? slot.start : "09:00",
              end: typeof slot.end === "string" ? slot.end : "17:00",
            };
          })
        : [],
      timeZone: typeof o.timeZone === "string" ? o.timeZone : null,
    };
  if (SIMPLE_CONDITION_TYPES.includes(type as SimpleConditionType))
    return { "@type": type as SimpleConditionType };
  return null;
}

function parseConditions(raw: unknown): MailRuleConditions {
  const o = obj(raw);
  const list = (v: unknown): MailRuleCondition[] =>
    Array.isArray(v)
      ? v.map(parseCondition).filter((x): x is MailRuleCondition => x !== null)
      : [];
  return {
    matchAll: list(o.matchAll),
    matchAny: list(o.matchAny),
    matchNone: list(o.matchNone),
  };
}

function parseActions(raw: unknown): MailRuleActions {
  const o = obj(raw);
  const redirectRaw = o.redirect ? obj(o.redirect) : null;
  const replyRaw = o.reply ? obj(o.reply) : null;
  return {
    addKeywords: flagSet(o.addKeywords),
    removeKeywords: flagSet(o.removeKeywords),
    clearKeywords: Boolean(o.clearKeywords),
    setImportance:
      typeof o.setImportance === "string"
        ? (o.setImportance as MailRuleImportanceLevel)
        : null,
    redirect: redirectRaw
      ? { addresses: flagSet(redirectRaw.addresses), keepCopy: Boolean(redirectRaw.keepCopy) }
      : null,
    reply: replyRaw
      ? {
          subject: typeof replyRaw.subject === "string" ? replyRaw.subject : null,
          textBody: typeof replyRaw.textBody === "string" ? replyRaw.textBody : "",
          htmlBody: typeof replyRaw.htmlBody === "string" ? replyRaw.htmlBody : null,
          days: Number(replyRaw.days ?? 7),
        }
      : null,
    copyTo: flagSet(o.copyTo),
    moveTo: flagSet(o.moveTo),
    discard: Boolean(o.discard),
    reject: o.reject ? { reason: String(obj(o.reject).reason ?? "") } : null,
    stopProcessing: Boolean(o.stopProcessing),
  };
}

/** Normalise a server answer into the complete local shape. */
export function mailRuleOf(raw: unknown): MailRule {
  const o = obj(raw);
  return {
    id: String(o.id ?? ""),
    name: typeof o.name === "string" ? o.name : "",
    isEnabled: Boolean(o.isEnabled),
    position: Number(o.position ?? 0),
    conditions: parseConditions(o.conditions),
    actions: parseActions(o.actions),
  };
}

/** The object sent in `create` / `update` (the id is the set key). */
export function mailRuleWire(rule: MailRule): Record<string, unknown> {
  return {
    name: rule.name,
    isEnabled: rule.isEnabled,
    position: rule.position,
    conditions: rule.conditions,
    actions: rule.actions,
  };
}

export function newMailRule(folderId?: Id): MailRule {
  return {
    id: "",
    name: t("New rule"),
    isEnabled: true,
    position: 0,
    conditions: {
      matchAll: [
        {
          "@type": "From",
          operator: "contains",
          values: {},
        },
      ],
      matchAny: [],
      matchNone: [],
    },
    actions: {
      ...emptyActions(),
      moveTo: folderId ? { [folderId]: true } : {},
      addKeywords: folderId ? {} : { $seen: true },
    },
  };
}

/** Values of an address/text test, as one editable comma-separated field. */
export function valuesText(values: FlagSet): string {
  return splitList(values).join(", ");
}

export function textToValues(text: string): FlagSet {
  const out: FlagSet = {};
  for (const part of text.split(/[,\n]/)) {
    const v = part.trim();
    if (v) out[v] = true;
  }
  return out;
}

export function conditionTypeLabel(condition: MailRuleCondition): string {
  switch (condition["@type"]) {
    case "From":
      return t("From");
    case "To":
      return t("To");
    case "Cc":
      return t("Cc");
    case "ToOrCc":
      return t("To or Cc");
    case "SentToMe":
      return t("Sent to me");
    case "Subject":
      return t("Subject");
    case "Body":
      return t("Body");
    case "SubjectOrBody":
      return t("Subject or body");
    case "Header":
      return t("Other header…");
    case "HeaderExists":
      return t("Header exists");
    case "SizeOver":
    case "SizeUnder":
      return t("Message size");
    case "HasAttachment":
      return t("Has attachment");
    case "AttachmentName":
      return t("Attachment name");
    case "AttachmentType":
      return t("Attachment type");
    case "Importance":
      return t("Priority");
    case "Sensitivity":
      return t("Sensitivity");
    case "MessageType":
      return t("Message type");
    case "MailingList":
      return t("Mailing list");
    case "RecipientAddress":
      return t("Recipient address");
    case "RecipientDetail":
      return t("Recipient detail");
    case "SpamScore":
      return t("Spam score");
    case "ReceivedAfter":
      return t("Received after");
    case "ReceivedBefore":
      return t("Received before");
    case "Schedule":
      return t("Schedule");
    case "Keyword":
      return t("Keyword");
    case "AnyKeyword":
      return t("Any keyword");
    case "PrivateEvent":
      return t("Private event");
    case "Flagged":
      return t("Star");
    case "IsAway":
      return t("Out of office");
  }
}

export function describeMailRule(rule: MailRule, folderName?: (id: Id) => string): string {
  const opLabel = (op: string) =>
    op === "is"
      ? t("is")
      : op === "contains"
        ? t("contains")
        : op === "domain"
          ? t("domain")
          : t("matches (wildcards * ?)");
  const levelLabel = (level: MailRuleImportanceLevel) =>
    level === "high" ? t("High") : level === "low" ? t("Low") : t("Normal");
  const conditionsFor = (list: MailRuleCondition[]) =>
    list.map((c) => {
      if ("values" in c)
        return t("{field} {op} {value}", {
          field:
            c["@type"] === "Header" ? c.header : conditionTypeLabel(c),
          op: opLabel(c.operator),
          value: valuesText(c.values),
        });
      switch (c["@type"]) {
        case "HeaderExists":
          return t("{field} exists", { field: c.header });
        case "SizeOver":
          return t("size is over {n} KB", { n: c.kilobytes });
        case "SizeUnder":
          return t("size is under {n} KB", { n: c.kilobytes });
        case "Importance":
          return t("Priority: {level}", { level: levelLabel(c.level) });
        case "Keyword":
          return `${conditionTypeLabel(c)}: ${valuesText(c.keywords)}`;
        default:
          return conditionTypeLabel(c);
      }
    });
  const parts: string[] = [];
  const all = conditionsFor(rule.conditions.matchAll);
  const any = conditionsFor(rule.conditions.matchAny);
  const none = conditionsFor(rule.conditions.matchNone);
  if (all.length) parts.push(`${t("all of the following match")}: ${all.join(", ")}`);
  if (any.length) parts.push(`${t("any of the following match")}: ${any.join(", ")}`);
  if (none.length) parts.push(`${t("none of the following match")}: ${none.join(", ")}`);

  const acts: string[] = [];
  const folder = (id: Id) => folderName?.(id) ?? id;
  for (const id of splitList(rule.actions.moveTo))
    acts.push(t("move to {folder}", { folder: folder(id) }));
  for (const id of splitList(rule.actions.copyTo))
    acts.push(t("copy to {folder}", { folder: folder(id) }));
  if (rule.actions.redirect)
    acts.push(
      t("forward to {address}", { address: valuesText(rule.actions.redirect.addresses) }),
    );
  if (rule.actions.addKeywords?.$seen) acts.push(t("mark it read"));
  if (rule.actions.addKeywords?.$flagged) acts.push(t("star it"));
  const add = splitList(rule.actions.addKeywords).filter(
    (k) => k !== "$seen" && k !== "$flagged",
  );
  if (add.length) acts.push(t("add {flag}", { flag: add.join(", ") }));
  const remove = splitList(rule.actions.removeKeywords);
  if (remove.length) acts.push(t("remove {flag}", { flag: remove.join(", ") }));
  if (rule.actions.setImportance)
    acts.push(t("Priority: {level}", { level: levelLabel(rule.actions.setImportance) }));
  if (rule.actions.discard) acts.push(t("delete it"));
  if (rule.actions.reject) acts.push(t("reject it"));
  if (rule.actions.reply) acts.push(t("Auto-reply"));
  if (rule.actions.stopProcessing) acts.push(t("stop"));
  return t("{tests} → {actions}", {
    tests: parts.length ? parts.join("; ") : t("always"),
    actions: acts.join(", "),
  });
}

export type MailRuleActionItem =
  | { kind: "move"; mailboxId: string; copy: boolean }
  | { kind: "redirect"; addresses: string; keepCopy: boolean }
  | { kind: "markread" }
  | { kind: "star" }
  | { kind: "addKeyword"; keyword: string }
  | { kind: "removeKeyword"; keyword: string }
  | { kind: "priority"; level: MailRuleImportanceLevel }
  | { kind: "discard" }
  | { kind: "reject"; reason: string }
  | { kind: "stop" };

export function actionsToItems(actions: MailRuleActions): MailRuleActionItem[] {
  const out: MailRuleActionItem[] = [];
  for (const id of splitList(actions.moveTo))
    out.push({ kind: "move", mailboxId: id, copy: false });
  for (const id of splitList(actions.copyTo))
    out.push({ kind: "move", mailboxId: id, copy: true });
  if (actions.redirect)
    out.push({
      kind: "redirect",
      addresses: splitList(actions.redirect.addresses).join(", "),
      keepCopy: actions.redirect.keepCopy,
    });
  if (actions.addKeywords?.$seen) out.push({ kind: "markread" });
  if (actions.addKeywords?.$flagged) out.push({ kind: "star" });
  for (const k of splitList(actions.addKeywords).filter(
    (x) => x !== "$seen" && x !== "$flagged",
  ))
    out.push({ kind: "addKeyword", keyword: k });
  for (const k of splitList(actions.removeKeywords))
    out.push({ kind: "removeKeyword", keyword: k });
  if (actions.setImportance)
    out.push({ kind: "priority", level: actions.setImportance });
  if (actions.discard) out.push({ kind: "discard" });
  if (actions.reject) out.push({ kind: "reject", reason: actions.reject.reason });
  if (actions.stopProcessing) out.push({ kind: "stop" });
  return out;
}

export function itemsToActions(
  items: MailRuleActionItem[],
  base: MailRuleActions = emptyActions(),
): MailRuleActions {
  const next = emptyActions();
  // Fields this editor does not draw are kept as the server returned them.
  next.clearKeywords = base.clearKeywords;
  next.reply = base.reply;
  for (const item of items) {
    switch (item.kind) {
      case "move":
        if (item.mailboxId) {
          if (item.copy) next.copyTo[item.mailboxId] = true;
          else next.moveTo[item.mailboxId] = true;
        }
        break;
      case "redirect": {
        const addresses = textToValues(item.addresses);
        if (Object.keys(addresses).length)
          next.redirect = { addresses, keepCopy: item.keepCopy };
        break;
      }
      case "markread":
        next.addKeywords.$seen = true;
        break;
      case "star":
        next.addKeywords.$flagged = true;
        break;
      case "addKeyword": {
        const keyword = item.keyword.trim();
        if (keyword) next.addKeywords[keyword] = true;
        break;
      }
      case "removeKeyword": {
        const keyword = item.keyword.trim();
        if (keyword) next.removeKeywords[keyword] = true;
        break;
      }
      case "priority":
        next.setImportance = item.level;
        break;
      case "discard":
        next.discard = true;
        break;
      case "reject":
        next.reject = { reason: item.reason.trim() || "Message rejected" };
        break;
      case "stop":
        next.stopProcessing = true;
        break;
    }
  }
  return next;
}

const HEADER_NAME_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Whether Stalwart would refuse this rule, or the editor left a required part
 * blank. Mirrors the validation the server performs on create and update:
 * conditions need non-empty values (and valid header names), actions need at
 * least one thing to do, reject stands alone, and no keyword is both added and
 * removed.
 */
export function mailRuleInvalid(rule: MailRule): boolean {
  for (const list of [
    rule.conditions.matchAll,
    rule.conditions.matchAny,
    rule.conditions.matchNone,
  ]) {
    for (const c of list) {
      if ("values" in c) {
        const values = Object.keys(c.values);
        if (!values.length) return true;
        if (c["@type"] === "Header" && !HEADER_NAME_RE.test(c.header)) return true;
        if ("operator" in c && c.operator === "domain") {
          for (const value of values) {
            if (!/^[^\s@*?\\]+$/.test(value.replace(/^@/, ""))) return true;
          }
        }
      }
      if (c["@type"] === "HeaderExists" && !HEADER_NAME_RE.test(c.header))
        return true;
      if (c["@type"] === "Keyword" && !Object.keys(c.keywords).length) return true;
      if (
        (c["@type"] === "SizeOver" || c["@type"] === "SizeUnder") &&
        (!Number.isFinite(c.kilobytes) || c.kilobytes < 1)
      )
        return true;
      if (c["@type"] === "Schedule" && !c.slots.length) return true;
    }
  }
  const a = rule.actions;
  const added = Object.keys(a.addKeywords).map((k) => k.trim().toLowerCase());
  const removed = Object.keys(a.removeKeywords).map((k) => k.trim().toLowerCase());
  if (added.some((k) => !k) || removed.some((k) => !k)) return true;
  if (added.some((k) => removed.includes(k))) return true;
  const moveCopy =
    Object.keys(a.moveTo).length + Object.keys(a.copyTo).length;
  const hasOther =
    added.length > 0 ||
    removed.length > 0 ||
    a.clearKeywords ||
    Boolean(a.setImportance) ||
    Boolean(a.redirect) ||
    Boolean(a.reply) ||
    moveCopy > 0 ||
    a.discard;
  const hasAny = hasOther || Boolean(a.reject) || a.stopProcessing;
  if (!hasAny) return true;
  if (a.reject) {
    if (!a.reject.reason.trim() || hasOther) return true;
  }
  if (a.redirect && !Object.keys(a.redirect.addresses).length) return true;
  return false;
}

export function newMailRuleCondition(kind: string): MailRuleCondition {
  switch (kind) {
    case "to":
      return { "@type": "To", operator: "contains", values: {} };
    case "cc":
      return { "@type": "Cc", operator: "contains", values: {} };
    case "subject":
      return { "@type": "Subject", operator: "contains", values: {} };
    case "body":
      return { "@type": "Body", operator: "contains", values: {} };
    case "header":
      return { "@type": "Header", header: "", operator: "contains", values: {} };
    case "size":
      return { "@type": "SizeOver", kilobytes: 1024 };
    case "attachment":
      return { "@type": "HasAttachment" };
    case "importance":
      return { "@type": "Importance", level: "high" };
    case "mailingList":
      return { "@type": "MailingList" };
    default:
      return { "@type": "From", operator: "contains", values: {} };
  }
}
