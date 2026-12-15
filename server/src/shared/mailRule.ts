/**
 * Stalwart's native mail rules (`x:MailRule`) and sender lists
 * (`x:BlockedSender`, `x:SafeSender`) — the wire shape and validation shared
 * by the browser and the mock.
 *
 * Stalwart compiles these objects into its `managed` Sieve script. The browser
 * editor reads and writes them, the mock reproduces the server's parsing and
 * canonicalisation, and both use these definitions so they cannot drift.
 */
import type { Id } from "./jmap.js";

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

export const ADDRESS_OPERATORS: readonly MailRuleAddressOperator[] = [
  "is",
  "contains",
  "domain",
  "matches",
];
export const TEXT_OPERATORS: readonly MailRuleTextOperator[] = [
  "contains",
  "is",
  "matches",
];
export const IMPORTANCE_LEVELS: readonly MailRuleImportanceLevel[] = [
  "low",
  "normal",
  "high",
];
export const SENSITIVITY_LEVELS: readonly MailRuleSensitivityLevel[] = [
  "normal",
  "personal",
  "private",
  "confidential",
];
export const MESSAGE_KINDS: readonly MailRuleMessageKind[] = [
  "meetingRequest",
  "meetingResponse",
  "meetingCancellation",
  "nonDeliveryReport",
  "readReceipt",
  "automaticReply",
  "signed",
  "encrypted",
  "automaticForward",
  "voicemail",
];
export const SENT_TO_ME_PLACEMENTS: readonly MailRuleSentToMePlacement[] = [
  "to",
  "cc",
  "toOrCc",
  "notTo",
  "onlyTo",
];

export const ADDRESS_CONDITION_TYPES = [
  "From",
  "To",
  "Cc",
  "ToOrCc",
  "RecipientAddress",
] as const;
export const TEXT_CONDITION_TYPES = [
  "Subject",
  "Body",
  "SubjectOrBody",
  "AttachmentName",
  "AttachmentType",
  "RecipientDetail",
] as const;
export const SIMPLE_CONDITION_TYPES = [
  "HasAttachment",
  "MailingList",
  "PrivateEvent",
  "AnyKeyword",
  "Flagged",
  "IsAway",
] as const;

export type SimpleConditionType = (typeof SIMPLE_CONDITION_TYPES)[number];
export type AddressConditionType = (typeof ADDRESS_CONDITION_TYPES)[number];
export type TextConditionType = (typeof TEXT_CONDITION_TYPES)[number];
export type MailRuleConditionList = "matchAll" | "matchAny" | "matchNone";
export type FlagSet = Record<string, true>;

interface AddressCondition {
  operator: MailRuleAddressOperator;
  values: FlagSet;
}
interface TextCondition {
  operator: MailRuleTextOperator;
  values: FlagSet;
}

export type MailRuleCondition =
  | ({ "@type": AddressConditionType } & AddressCondition)
  | ({ "@type": TextConditionType } & TextCondition)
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
  /** Conditions from a newer server this client does not parse, kept per list. */
  unparsed?: Partial<Record<MailRuleConditionList, Record<string, unknown>[]>>;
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
  /** Action properties from a newer server, kept untouched. */
  extra?: Record<string, unknown>;
}

export interface MailRule {
  id: Id;
  name: string;
  isEnabled: boolean;
  position: number;
  conditions: MailRuleConditions;
  actions: MailRuleActions;
  /** Top-level properties from a newer server, kept untouched. */
  extra?: Record<string, unknown>;
}

export interface SenderEntry {
  id: Id;
  address: string;
}

export const HEADER_NAME_RE = /^[A-Za-z0-9._-]+$/;
const DOMAIN_RE = /^[^\s@*?\\]+$/;
const ADDRESS_LOCAL_RE = /^[^\s@]+$/;
const WEEKDAYS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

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
  if ((ADDRESS_CONDITION_TYPES as readonly string[]).includes(type)) {
    return {
      "@type": type as AddressConditionType,
      operator: (o.operator === undefined ? "is" : String(o.operator)) as MailRuleAddressOperator,
      values: flagSet(o.values),
    };
  }
  if ((TEXT_CONDITION_TYPES as readonly string[]).includes(type)) {
    return {
      "@type": type as TextConditionType,
      operator: (o.operator === undefined
        ? "contains"
        : String(o.operator)) as MailRuleTextOperator,
      values: flagSet(o.values),
    };
  }
  if (type === "Header")
    return {
      "@type": "Header",
      header: typeof o.header === "string" ? o.header : "",
      operator: (o.operator === undefined
        ? "contains"
        : String(o.operator)) as MailRuleTextOperator,
      values: flagSet(o.values),
    };
  if (type === "HeaderExists")
    return { "@type": "HeaderExists", header: typeof o.header === "string" ? o.header : "" };
  if (type === "SizeOver" || type === "SizeUnder")
    return { "@type": type, kilobytes: Number(o.kilobytes ?? 1) };
  if (type === "Importance")
    return {
      "@type": "Importance",
      level: (o.level === undefined ? "low" : String(o.level)) as MailRuleImportanceLevel,
    };
  if (type === "Sensitivity")
    return {
      "@type": "Sensitivity",
      level: (o.level === undefined
        ? "normal"
        : String(o.level)) as MailRuleSensitivityLevel,
    };
  if (type === "MessageType")
    return {
      "@type": "MessageType",
      kind: (o.kind === undefined
        ? "meetingRequest"
        : String(o.kind)) as MailRuleMessageKind,
    };
  if (type === "SentToMe")
    return {
      "@type": "SentToMe",
      placement: (o.placement === undefined
        ? "to"
        : String(o.placement)) as MailRuleSentToMePlacement,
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
  if ((SIMPLE_CONDITION_TYPES as readonly string[]).includes(type))
    return { "@type": type as SimpleConditionType };
  return null;
}

function parseConditions(raw: unknown): MailRuleConditions {
  const o = obj(raw);
  const result: MailRuleConditions = { matchAll: [], matchAny: [], matchNone: [] };
  for (const listName of ["matchAll", "matchAny", "matchNone"] as const) {
    const rawList = o[listName];
    if (!Array.isArray(rawList)) continue;
    for (const entry of rawList) {
      const parsed = parseCondition(entry);
      if (parsed) result[listName].push(parsed);
      else {
        const unparsed = result.unparsed ?? {};
        (unparsed[listName] ??= []).push(obj(entry));
        result.unparsed = unparsed;
      }
    }
  }
  return result;
}

const KNOWN_ACTION_KEYS = new Set([
  "addKeywords",
  "removeKeywords",
  "clearKeywords",
  "setImportance",
  "redirect",
  "reply",
  "copyTo",
  "moveTo",
  "discard",
  "reject",
  "stopProcessing",
]);

function parseActions(raw: unknown): MailRuleActions {
  const o = obj(raw);
  const redirectRaw = o.redirect ? obj(o.redirect) : null;
  const replyRaw = o.reply ? obj(o.reply) : null;
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(o))
    if (!KNOWN_ACTION_KEYS.has(key)) extra[key] = value;
  const parsed: MailRuleActions = {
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
  if (Object.keys(extra).length) parsed.extra = extra;
  return parsed;
}

/** Normalise a server answer into the complete local shape. */
export function mailRuleOf(raw: unknown): MailRule {
  const o = obj(raw);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(o))
    if (!["id", "name", "isEnabled", "position", "conditions", "actions"].includes(key))
      extra[key] = value;
  const rule: MailRule = {
    id: String(o.id ?? ""),
    name: typeof o.name === "string" ? o.name : "",
    isEnabled: Boolean(o.isEnabled),
    position: Number(o.position ?? 0),
    conditions: parseConditions(o.conditions),
    actions: parseActions(o.actions),
  };
  if (Object.keys(extra).length) rule.extra = extra;
  return rule;
}

function wireConditions(conditions: MailRuleConditions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const listName of ["matchAll", "matchAny", "matchNone"] as const) {
    out[listName] = [
      ...conditions[listName],
      ...(conditions.unparsed?.[listName] ?? []),
    ];
  }
  return out;
}

function wireActions(actions: MailRuleActions): Record<string, unknown> {
  const { extra, ...known } = actions;
  return { ...(extra ?? {}), ...known };
}

/** The object sent in `create` / `update` (the id is the set key). */
export function mailRuleWire(rule: MailRule): Record<string, unknown> {
  return {
    ...(rule.extra ?? {}),
    name: rule.name,
    isEnabled: rule.isEnabled,
    position: rule.position,
    conditions: wireConditions(rule.conditions),
    actions: wireActions(rule.actions),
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

export function isValidDomain(domain: string): boolean {
  return Boolean(domain) && DOMAIN_RE.test(domain);
}

export function isValidEmailAddress(address: string): boolean {
  if (/\s/.test(address)) return false;
  const at = address.indexOf("@");
  if (at <= 0 || at !== address.lastIndexOf("@") || at === address.length - 1) return false;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  return ADDRESS_LOCAL_RE.test(local) && isValidDomain(domain);
}

/** A blocked/safe sender entry: an email address or a domain written `@domain`. */
export function isValidSenderEntry(value: string): boolean {
  const entry = value.trim().toLowerCase();
  if (!entry) return false;
  if (entry.startsWith("@")) {
    const domain = entry.slice(1);
    return isValidDomain(domain) && !domain.includes("@");
  }
  return isValidEmailAddress(entry);
}

function validKeyword(keyword: string): boolean {
  const value = keyword.trim();
  return value.length > 0 && !/[\s\x00-\x1f\x7f]/.test(value);
}

/**
 * Whether Stalwart would refuse this rule, with the reason, or null. Mirrors
 * the server's canonicalisation on create and update. `rejectOpaque` also
 * refuses properties/conditions/actions this schema does not know, which is
 * what a server does; the browser leaves them alone on a rule it read from a
 * newer server.
 */
export function mailRuleInvalid(
  rule: MailRule,
  { rejectOpaque = false }: { rejectOpaque?: boolean } = {},
): string | null {
  if (!rule.name.trim()) return "The rule name must not be empty.";
  if (rejectOpaque) {
    if (rule.extra && Object.keys(rule.extra).length)
      return "The rule has an unknown property.";
    if (rule.actions.extra && Object.keys(rule.actions.extra).length)
      return "The rule actions have an unknown property.";
    if (
      rule.conditions.unparsed &&
      Object.values(rule.conditions.unparsed).some((list) => list && list.length)
    )
      return "The rule has an unknown condition.";
  }
  for (const listName of ["matchAll", "matchAny", "matchNone"] as const) {
    for (const c of rule.conditions[listName]) {
      if ((ADDRESS_CONDITION_TYPES as readonly string[]).includes(c["@type"])) {
        const a = c as Extract<MailRuleCondition, { operator: MailRuleAddressOperator }>;
        if (!ADDRESS_OPERATORS.includes(a.operator))
          return `Invalid address operator ${JSON.stringify(a.operator)}.`;
        const values = Object.keys(a.values);
        if (!values.length) return "The rule values must not be empty.";
        if (a.operator === "domain") {
          for (const value of values)
            if (!isValidDomain(value.replace(/^@/, "")))
              return `Invalid domain ${JSON.stringify(value)}.`;
        }
      } else if ((TEXT_CONDITION_TYPES as readonly string[]).includes(c["@type"])) {
        const t = c as Extract<MailRuleCondition, { operator: MailRuleTextOperator }>;
        if (!TEXT_OPERATORS.includes(t.operator))
          return `Invalid text operator ${JSON.stringify(t.operator)}.`;
        if (!Object.keys(t.values).length) return "The rule values must not be empty.";
      } else if (c["@type"] === "Header") {
        if (!HEADER_NAME_RE.test(c.header))
          return `Invalid header name ${JSON.stringify(c.header)}.`;
        if (!TEXT_OPERATORS.includes(c.operator))
          return `Invalid text operator ${JSON.stringify(c.operator)}.`;
        if (!Object.keys(c.values).length) return "The rule values must not be empty.";
      } else if (c["@type"] === "HeaderExists") {
        if (!HEADER_NAME_RE.test(c.header))
          return `Invalid header name ${JSON.stringify(c.header)}.`;
      } else if (c["@type"] === "SizeOver" || c["@type"] === "SizeUnder") {
        if (
          !Number.isFinite(c.kilobytes) ||
          c.kilobytes < 1 ||
          c.kilobytes > 4294967296
        )
          return "Invalid rule size.";
      } else if (c["@type"] === "Importance") {
        if (!IMPORTANCE_LEVELS.includes(c.level))
          return `Invalid importance ${JSON.stringify(c.level)}.`;
      } else if (c["@type"] === "Sensitivity") {
        if (!SENSITIVITY_LEVELS.includes(c.level))
          return `Invalid sensitivity ${JSON.stringify(c.level)}.`;
      } else if (c["@type"] === "MessageType") {
        if (!MESSAGE_KINDS.includes(c.kind))
          return `Invalid message type ${JSON.stringify(c.kind)}.`;
      } else if (c["@type"] === "SentToMe") {
        if (!SENT_TO_ME_PLACEMENTS.includes(c.placement))
          return `Invalid placement ${JSON.stringify(c.placement)}.`;
      } else if (c["@type"] === "SpamScore") {
        if (!Number.isFinite(c.percent) || c.percent < 0 || c.percent > 100)
          return "Invalid spam score.";
      } else if (c["@type"] === "ReceivedAfter" || c["@type"] === "ReceivedBefore") {
        if (!c.date || Number.isNaN(Date.parse(c.date))) return "Invalid date.";
      } else if (c["@type"] === "Keyword") {
        const keywords = Object.keys(c.keywords);
        if (!keywords.length) return "The rule keywords must not be empty.";
        if (keywords.some((k) => !validKeyword(k))) return "Invalid keyword.";
      } else if (c["@type"] === "Schedule") {
        if (!c.slots.length) return "The rule schedule slots must not be empty.";
        for (const slot of c.slots) {
          const days = Object.keys(slot.days);
          if (!days.length || days.some((d) => !WEEKDAYS.has(d.toLowerCase())))
            return "Invalid schedule days.";
          if (!TIME_RE.test(slot.start) || !TIME_RE.test(slot.end))
            return "Invalid schedule time.";
        }
      }
    }
  }
  const a = rule.actions;
  const added = Object.keys(a.addKeywords).map((k) => k.trim().toLowerCase());
  const removed = Object.keys(a.removeKeywords).map((k) => k.trim().toLowerCase());
  if (added.some((k) => !validKeyword(k)) || removed.some((k) => !validKeyword(k)))
    return "Invalid keyword.";
  if (added.some((k) => removed.includes(k)))
    return "The keyword cannot be both added and removed.";
  if (a.setImportance && !IMPORTANCE_LEVELS.includes(a.setImportance))
    return `Invalid importance ${JSON.stringify(a.setImportance)}.`;
  if (a.redirect) {
    const addresses = Object.keys(a.redirect.addresses);
    if (!addresses.length) return "The rule redirect addresses must not be empty.";
    if (addresses.some((address) => !isValidEmailAddress(address)))
      return "Invalid redirect address.";
  }
  if (a.reply && !a.reply.textBody.trim()) return "The reply text must not be empty.";
  const moves = Object.keys(a.moveTo).length + Object.keys(a.copyTo).length;
  const hasOther =
    added.length > 0 ||
    removed.length > 0 ||
    a.clearKeywords ||
    Boolean(a.setImportance) ||
    Boolean(a.redirect) ||
    Boolean(a.reply) ||
    moves > 0 ||
    a.discard;
  const hasAny = hasOther || Boolean(a.reject) || a.stopProcessing;
  if (!hasAny) return "The rule actions must not be empty.";
  if (a.reject) {
    if (!a.reject.reason.trim()) return "The rule reject reason must not be empty.";
    if (hasOther) return "A rule that rejects mail cannot have other actions.";
  }
  return null;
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
  next.extra = base.extra;
  const redirectAddresses: FlagSet = {};
  let redirectKeepCopy = false;
  for (const item of items) {
    switch (item.kind) {
      case "move":
        if (item.mailboxId) {
          if (item.copy) next.copyTo[item.mailboxId] = true;
          else next.moveTo[item.mailboxId] = true;
        }
        break;
      case "redirect": {
        for (const address of Object.keys(textToValues(item.addresses)))
          redirectAddresses[address] = true;
        if (item.keepCopy) redirectKeepCopy = true;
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
  if (Object.keys(redirectAddresses).length)
    next.redirect = { addresses: redirectAddresses, keepCopy: redirectKeepCopy };
  return next;
}
