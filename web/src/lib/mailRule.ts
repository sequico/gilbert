/**
 * Native Stalwart mail rules (`x:MailRule`) and sender lists
 * (`x:BlockedSender`, `x:SafeSender`). The wire shape, parsing, writing and
 * validation are shared with the server tier in `@gilbert/shared/mailRule`;
 * this module adds the English-keyed labels and summaries the UI draws.
 */
import {
  emptyActions,
  valuesText,
  type MailRule,
  type MailRuleCondition,
  type MailRuleImportanceLevel,
  type MailRuleMessageKind,
  type MailRuleSentToMePlacement,
  type MailRuleSensitivityLevel,
} from "@gilbert/shared/mailRule";
import { t } from "@/lib/i18n";
import type { Id } from "@/jmap/types";

export {
  actionsToItems,
  emptyActions,
  emptyConditions,
  isValidEmailAddress,
  isValidSenderEntry,
  itemsToActions,
  mailRuleInvalid,
  mailRuleOf,
  mailRuleWire,
  textToValues,
  valuesText,
} from "@gilbert/shared/mailRule";
export type {
  MailRule,
  MailRuleActionItem,
  MailRuleActions,
  MailRuleCondition,
  MailRuleConditions,
  MailRuleImportanceLevel,
  MailRuleMessageKind,
  MailRuleSentToMePlacement,
  MailRuleSensitivityLevel,
  SenderEntry,
} from "@gilbert/shared/mailRule";

export function newMailRule(folderId?: Id): MailRule {
  const actions = emptyActions();
  if (folderId) actions.moveTo[folderId] = true;
  else actions.addKeywords.$seen = true;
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
    actions,
  };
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
    default:
      return "";
  }
}

export function placementLabel(placement: MailRuleSentToMePlacement): string {
  switch (placement) {
    case "to":
      return t("To");
    case "cc":
      return t("Cc");
    case "toOrCc":
      return t("To or Cc");
    case "notTo":
      return t("Not to me");
    case "onlyTo":
      return t("Only to me");
    default:
      return "";
  }
}

export function sensitivityLabel(level: MailRuleSensitivityLevel): string {
  switch (level) {
    case "normal":
      return t("Normal");
    case "personal":
      return t("Personal");
    case "private":
      return t("Private");
    case "confidential":
      return t("Confidential");
    default:
      return "";
  }
}

export function messageKindLabel(kind: MailRuleMessageKind): string {
  switch (kind) {
    case "meetingRequest":
      return t("Meeting request");
    case "meetingResponse":
      return t("Meeting response");
    case "meetingCancellation":
      return t("Meeting cancellation");
    case "nonDeliveryReport":
      return t("Delivery report");
    case "readReceipt":
      return t("Read receipt");
    case "automaticReply":
      return t("Automatic reply");
    case "signed":
      return t("Signed");
    case "encrypted":
      return t("Encrypted");
    case "automaticForward":
      return t("Automatic forward");
    case "voicemail":
      return t("Voicemail");
    default:
      return "";
  }
}

export function importanceLevelLabel(level: MailRuleImportanceLevel): string {
  return level === "high" ? t("High") : level === "low" ? t("Low") : t("Normal");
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
  const levelLabel = importanceLevelLabel;
  const conditionsFor = (list: MailRuleCondition[]) =>
    list.map((c) => {
      if ("values" in c)
        return t("{field} {op} {value}", {
          field: c["@type"] === "Header" ? c.header : conditionTypeLabel(c),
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
        case "SentToMe":
          return `${conditionTypeLabel(c)}: ${placementLabel(c.placement)}`;
        case "Sensitivity":
          return `${conditionTypeLabel(c)}: ${sensitivityLabel(c.level)}`;
        case "MessageType":
          return `${conditionTypeLabel(c)}: ${messageKindLabel(c.kind)}`;
        case "SpamScore":
          return `${conditionTypeLabel(c)}: ${c.percent}%`;
        case "ReceivedAfter":
        case "ReceivedBefore":
          return `${conditionTypeLabel(c)}: ${c.date}`;
        case "Schedule":
          return `${conditionTypeLabel(c)}: ${c.slots
            .map(
              (s) =>
                `${Object.keys(s.days).join("/")} ${s.start}-${s.end}`,
            )
            .join("; ")}`;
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
  for (const id of Object.keys(rule.actions.moveTo))
    acts.push(t("move to {folder}", { folder: folder(id) }));
  for (const id of Object.keys(rule.actions.copyTo))
    acts.push(t("copy to {folder}", { folder: folder(id) }));
  if (rule.actions.redirect)
    acts.push(
      t("forward to {address}", {
        address: valuesText(rule.actions.redirect.addresses),
      }),
    );
  if (rule.actions.addKeywords?.$seen) acts.push(t("mark it read"));
  if (rule.actions.addKeywords?.$flagged) acts.push(t("star it"));
  const add = Object.keys(rule.actions.addKeywords).filter(
    (k) => k !== "$seen" && k !== "$flagged",
  );
  if (add.length) acts.push(t("add {flag}", { flag: add.join(", ") }));
  const remove = Object.keys(rule.actions.removeKeywords);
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
