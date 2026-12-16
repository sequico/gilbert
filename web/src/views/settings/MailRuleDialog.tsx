import { errorMessage } from "@gilbert/shared/errors";
import {
  MESSAGE_KINDS,
  SENT_TO_ME_PLACEMENTS,
  SENSITIVITY_LEVELS,
} from "@gilbert/shared/mailRule";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Id } from "@/jmap/types";
import { isValidEmail } from "@/lib/address";
import { fromInputDateTime, toInputDateTime, toUTCDate } from "@/lib/dates";
import { t as translate } from "@/lib/i18n";
import {
  actionsToItems,
  conditionTypeLabel,
  itemsToActions,
  mailRuleInvalid,
  messageKindLabel,
  newMailRuleCondition,
  placementLabel,
  sensitivityLabel,
  textToValues,
  valuesText,
  type MailRule,
  type MailRuleActionItem,
  type MailRuleActions,
  type MailRuleCondition,
  type MailRuleConditions,
} from "@/lib/mailRule";
import { Dialog } from "@/ui/dialog";
import { toast } from "@/ui/toast";

interface FolderOption {
  id: Id;
  path: string;
}

const CONDITION_LISTS = [
  { key: "matchAll", label: "all of the following match" },
  { key: "matchAny", label: "any of the following match" },
  { key: "matchNone", label: "none of the following match" },
] as const;

const SINGLETON_ACTION_KINDS = new Set<MailRuleActionItem["kind"]>([
  "markread",
  "star",
  "redirect",
  "priority",
  "discard",
  "reject",
  "stop",
]);

function localDateValue(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : toInputDateTime(date);
}

function utcDateValue(local: string): string {
  if (!local) return "";
  const date = fromInputDateTime(local);
  return Number.isNaN(date.getTime()) ? "" : toUTCDate(date);
}

const ADDRESS_TYPES = ["From", "To", "Cc", "ToOrCc", "RecipientAddress"] as const;
const TEXT_TYPES = [
  "Subject",
  "Body",
  "SubjectOrBody",
  "AttachmentName",
  "AttachmentType",
  "RecipientDetail",
] as const;

function conditionKey(c: MailRuleCondition): string {
  switch (c["@type"]) {
    case "From":
      return "from";
    case "To":
      return "to";
    case "Cc":
      return "cc";
    case "Subject":
      return "subject";
    case "Body":
      return "body";
    case "Header":
      return "header";
    case "SizeOver":
    case "SizeUnder":
      return "size";
    case "HasAttachment":
      return "attachment";
    case "Importance":
      return "importance";
    case "MailingList":
      return "mailingList";
    default:
      return "other";
  }
}

const isAddress = (c: MailRuleCondition): boolean =>
  (ADDRESS_TYPES as readonly string[]).includes(c["@type"]);
const isText = (c: MailRuleCondition): boolean =>
  (TEXT_TYPES as readonly string[]).includes(c["@type"]);

function valueOf(c: MailRuleCondition): string {
  if (isAddress(c) || isText(c) || c["@type"] === "Header")
    return valuesText((c as { values: Record<string, true> }).values);
  if (c["@type"] === "Keyword") return valuesText(c.keywords);
  return "";
}

function withValue(c: MailRuleCondition, text: string): MailRuleCondition {
  if ("values" in c) return { ...c, values: textToValues(text) };
  if (c["@type"] === "Keyword") return { ...c, keywords: textToValues(text) };
  return c;
}

function actionValueWithoutId(
  item: MailRuleActionItem,
  folders: FolderOption[],
): MailRuleActionItem {
  if (item.kind === "move" && !item.mailboxId && folders[0])
    return { ...item, mailboxId: folders[0].id };
  return item;
}

function newActionItem(
  kind: MailRuleActionItem["kind"],
  folders: FolderOption[],
): MailRuleActionItem {
  switch (kind) {
    case "move":
      return { kind: "move", mailboxId: folders[0]?.id ?? "", copy: false };
    case "redirect":
      return { kind: "redirect", addresses: "", keepCopy: true };
    case "addKeyword":
      return { kind: "addKeyword", keyword: "" };
    case "removeKeyword":
      return { kind: "removeKeyword", keyword: "" };
    case "priority":
      return { kind: "priority", level: "normal" };
    case "reject":
      return { kind: "reject", reason: "" };
    case "markread":
    case "star":
    case "discard":
    case "stop":
      return { kind };
  }
}

export function MailRuleDialog({
  rule,
  folders,
  onClose,
  onSave,
}: {
  rule: MailRule;
  folders: FolderOption[];
  onClose: () => void;
  onSave: (rule: MailRule) => Promise<void>;
}) {
  const [name, setName] = useState(rule.name);
  const [conditions, setConditions] = useState<MailRuleConditions>(() => ({
    ...rule.conditions,
    matchAll: [...rule.conditions.matchAll],
    matchAny: [...rule.conditions.matchAny],
    matchNone: [...rule.conditions.matchNone],
    ...(rule.conditions.unparsed
      ? { unparsed: JSON.parse(JSON.stringify(rule.conditions.unparsed)) }
      : {}),
  }));
  const [items, setItems] = useState<MailRuleActionItem[]>(() =>
    actionItems(rule.actions, folders, !rule.id),
  );
  const [busy, setBusy] = useState(false);

  const setCondition = (
    listKey: (typeof CONDITION_LISTS)[number]["key"],
    i: number,
    next: MailRuleCondition,
  ) =>
    setConditions((c) => ({
      ...c,
      [listKey]: c[listKey].map((x, j) => (j === i ? next : x)),
    }));
  const removeCondition = (
    listKey: (typeof CONDITION_LISTS)[number]["key"],
    i: number,
  ) =>
    setConditions((c) => ({
      ...c,
      [listKey]: c[listKey].filter((_, j) => j !== i),
    }));
  const setAction = (i: number, next: MailRuleActionItem) =>
    setItems((xs) => xs.map((x, j) => (j === i ? next : x)));
  const singletonUsed = (kind: MailRuleActionItem["kind"], index: number) =>
    SINGLETON_ACTION_KINDS.has(kind) &&
    items.some((x, j) => j !== index && x.kind === kind);

  const invalidRedirect = items.some(
    (a) =>
      a.kind === "redirect" &&
      a.addresses
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .some((address) => !isValidEmail(address)),
  );
  const missingRedirect = items.some(
    (a) =>
      a.kind === "redirect" &&
      !a.addresses
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean).length,
  );
  const nameMissing = !name.trim();
  const candidate: MailRule = {
    ...rule,
    name: name.trim(),
    conditions,
    actions: itemsToActions(items, rule.actions),
  };
  const hasRejectConflict =
    Boolean(candidate.actions.reject) &&
    (items.some((a) => a.kind !== "reject" && a.kind !== "stop") ||
      Boolean(candidate.actions.reply) ||
      candidate.actions.clearKeywords);
  const incompleteAction = items.some(
    (a) =>
      (a.kind === "move" && !a.mailboxId) ||
      ((a.kind === "addKeyword" || a.kind === "removeKeyword") &&
        !a.keyword.trim()) ||
      (a.kind === "reject" && !a.reason.trim()),
  );
  const ruleProblem = mailRuleInvalid(candidate);
  const invalidRule = ruleProblem !== null || incompleteAction;

  const submit = async () => {
    setBusy(true);
    try {
      await onSave(candidate);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const addAction = () => {
    setItems((xs) => {
      const moveUsed = folders[0]
        ? xs.some((x) => x.kind === "move" && x.mailboxId === folders[0]!.id && !x.copy)
        : true;
      const kind: MailRuleActionItem["kind"] = !moveUsed
        ? "move"
        : !xs.some((x) => x.kind === "markread")
          ? "markread"
          : "addKeyword";
      return [...xs, newActionItem(kind, folders)];
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={rule.id ? translate("Edit rule") : translate("New rule")}
      size="lg"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {translate("Cancel")}
          </button>
          {nameMissing ? (
            <span className="hint" style={{ color: "var(--danger)" }}>
              {translate("Give the rule a name before it can be saved.")}
            </span>
          ) : hasRejectConflict ? (
            <span className="hint" style={{ color: "var(--danger)" }}>
              {translate("A rule that rejects mail cannot have other actions.")}
            </span>
          ) : (
            invalidRule && (
              <span className="hint" style={{ color: "var(--danger)" }}>
                {translate("Fill in the conditions and actions before saving.")}
              </span>
            )
          )}
          <button
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={
              busy ||
              nameMissing ||
              invalidRule ||
              invalidRedirect ||
              missingRedirect
            }
          >
            {translate("Save")}
          </button>
        </>
      }
    >
      <div className="field">
        <label>{translate("Rule name")}</label>
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="label">{translate("When")}</span>
      </div>
      {CONDITION_LISTS.map(({ key: listKey, label }) => (
        <div key={listKey} style={{ marginBottom: 12 }}>
          <div className="hint" style={{ marginBottom: 6 }}>
            {translate(label)}
          </div>
          {conditions[listKey].map((c, i) => {
            const key = conditionKey(c);
            const address = isAddress(c);
            const text = isText(c);
            const op =
              isAddress(c) || text || c["@type"] === "Header"
                ? (c as { operator: string }).operator
                : "";
            return (
              <div
                key={`${listKey}-${i}`}
                className={`rule-row${c["@type"] === "Header" || c["@type"] === "HeaderExists" ? " named-header" : ""}`}
              >
                <select
                  className="select"
                  value={key}
                  onChange={(e) =>
                    setCondition(listKey, i, newMailRuleCondition(e.target.value))
                  }
                >
                  <option value="from">{translate("From")}</option>
                  <option value="to">{translate("To")}</option>
                  <option value="cc">{translate("Cc")}</option>
                  <option value="subject">{translate("Subject")}</option>
                  <option value="body">{translate("Body")}</option>
                  <option value="header">{translate("Other header…")}</option>
                  <option value="size">{translate("Message size")}</option>
                  <option value="attachment">{translate("Has attachment")}</option>
                  <option value="importance">{translate("Priority")}</option>
                  <option value="mailingList">{translate("Mailing list")}</option>
                  {key === "other" && (
                    <option value="other">{conditionTypeLabel(c)}</option>
                  )}
                </select>
                {(c["@type"] === "Header" || c["@type"] === "HeaderExists") && (
                  <input
                    className="input"
                    placeholder={translate("Header name")}
                    aria-label={translate("Header name")}
                    value={c.header}
                    onChange={(e) =>
                      setCondition(listKey, i, { ...c, header: e.target.value })
                    }
                  />
                )}
                {c["@type"] === "Importance" ? (
                  <>
                    <select
                      className="select"
                      value={c.level}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          level: e.target.value as typeof c.level,
                        })
                      }
                    >
                      <option value="low">{translate("Low")}</option>
                      <option value="normal">{translate("Normal")}</option>
                      <option value="high">{translate("High")}</option>
                    </select>
                    <span />
                  </>
                ) : c["@type"] === "SentToMe" ? (
                  <>
                    <select
                      className="select"
                      value={c.placement}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          placement: e.target.value as typeof c.placement,
                        })
                      }
                    >
                      {SENT_TO_ME_PLACEMENTS.map((p) => (
                        <option key={p} value={p}>
                          {placementLabel(p)}
                        </option>
                      ))}
                    </select>
                    <span />
                  </>
                ) : c["@type"] === "Sensitivity" ? (
                  <>
                    <select
                      className="select"
                      value={c.level}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          level: e.target.value as typeof c.level,
                        })
                      }
                    >
                      {SENSITIVITY_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {sensitivityLabel(level)}
                        </option>
                      ))}
                    </select>
                    <span />
                  </>
                ) : c["@type"] === "MessageType" ? (
                  <>
                    <select
                      className="select"
                      value={c.kind}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          kind: e.target.value as typeof c.kind,
                        })
                      }
                    >
                      {MESSAGE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {messageKindLabel(kind)}
                        </option>
                      ))}
                    </select>
                    <span />
                  </>
                ) : c["@type"] === "SpamScore" ? (
                  <>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={100}
                      value={c.percent}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          percent: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                    <span className="muted">%</span>
                  </>
                ) : c["@type"] === "ReceivedAfter" ||
                  c["@type"] === "ReceivedBefore" ? (
                  <>
                    <input
                      className="input"
                      type="datetime-local"
                      value={localDateValue(c.date)}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          date: utcDateValue(e.target.value),
                        })
                      }
                    />
                    <span />
                  </>
                ) : c["@type"] === "Schedule" ? (
                  <>
                    <input
                      className="input"
                      readOnly
                      value={c.slots
                        .map(
                          (s) =>
                            `${Object.keys(s.days).join("/")} ${s.start}-${s.end}`,
                        )
                        .join("; ")}
                    />
                    <span />
                  </>
                ) : c["@type"] === "HeaderExists" ? (
                  <>
                    <span />
                    <span />
                  </>
                ) : c["@type"] === "SizeOver" ||
                  c["@type"] === "SizeUnder" ? (
                  <>
                    <select
                      className="select"
                      value={c["@type"] === "SizeOver" ? "over" : "under"}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          "@type":
                            e.target.value === "over" ? "SizeOver" : "SizeUnder",
                          kilobytes: c.kilobytes,
                        })
                      }
                    >
                      <option value="over">{translate("is larger than")}</option>
                      <option value="under">{translate("is smaller than")}</option>
                    </select>
                    <div className="row">
                      <input
                        className="input"
                        type="number"
                        min={1}
                        value={c.kilobytes}
                        onChange={(e) =>
                          setCondition(listKey, i, {
                            ...c,
                            kilobytes: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                      />
                      <span className="muted">{translate("KB")}</span>
                    </div>
                  </>
                ) : c["@type"] === "Keyword" ? (
                  <>
                    <input
                      className="input"
                      placeholder={translate("Value")}
                      value={valuesText(c.keywords)}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          keywords: textToValues(e.target.value),
                        })
                      }
                    />
                    <span />
                  </>
                ) : address || text || c["@type"] === "Header" ? (
                  <>
                    <select
                      className="select"
                      value={op}
                      onChange={(e) =>
                        setCondition(listKey, i, {
                          ...c,
                          operator: e.target.value,
                        } as MailRuleCondition)
                      }
                    >
                      <option value="contains">{translate("contains")}</option>
                      <option value="is">{translate("is")}</option>
                      <option value="matches">
                        {translate("matches (wildcards * ?)")}
                      </option>
                      {address && (
                        <option value="domain">{translate("domain")}</option>
                      )}
                    </select>
                    <input
                      className="input"
                      placeholder={translate("Value")}
                      value={valueOf(c)}
                      onChange={(e) =>
                        setCondition(listKey, i, withValue(c, e.target.value))
                      }
                    />
                  </>
                ) : (
                  <>
                    <span />
                    <span />
                  </>
                )}
                <button
                  className="icon-btn sm danger"
                  aria-label={translate("Remove condition")}
                  onClick={() => removeCondition(listKey, i)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            );
          })}
          <button
            className="btn btn-ghost btn-sm"
            onClick={() =>
              setConditions((cur) => ({
                ...cur,
                [listKey]: [...cur[listKey], newMailRuleCondition("from")],
              }))
            }
          >
            <Plus size={14} /> {translate("Add condition")}
          </button>
        </div>
      ))}

      <div className="row" style={{ margin: "16px 0 8px" }}>
        <span className="label">{translate("Then")}</span>
      </div>
      {items.map((a, i) => (
        <div key={i} className="rule-row actions">
          <select
            className="select"
            value={a.kind}
            onChange={(e) =>
              setAction(
                i,
                newActionItem(e.target.value as MailRuleActionItem["kind"], folders),
              )
            }
          >
            <option value="move">{translate("Move to folder")}</option>
            <option value="markread" disabled={singletonUsed("markread", i)}>
              {translate("Mark as read")}
            </option>
            <option value="star" disabled={singletonUsed("star", i)}>
              {translate("Star")}
            </option>
            <option value="addKeyword">{translate("Add label / keyword")}</option>
            <option value="removeKeyword">
              {translate("Remove label / keyword")}
            </option>
            <option value="redirect" disabled={singletonUsed("redirect", i)}>
              {translate("Forward to")}
            </option>
            <option value="priority" disabled={singletonUsed("priority", i)}>
              {translate("Priority")}
            </option>
            <option value="discard" disabled={singletonUsed("discard", i)}>
              {translate("Delete")}
            </option>
            <option value="reject" disabled={singletonUsed("reject", i)}>
              {translate("Reject with message")}
            </option>
            <option value="stop" disabled={singletonUsed("stop", i)}>
              {translate("Stop processing more rules")}
            </option>
          </select>
          {a.kind === "move" ? (
            <div className="row">
              <select
                className="select"
                value={a.mailboxId}
                onChange={(e) =>
                  setAction(i, { ...a, mailboxId: e.target.value })
                }
              >
                {!folders.some((f) => f.id === a.mailboxId) && (
                  <option value={a.mailboxId}>{a.mailboxId}</option>
                )}
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.path}
                  </option>
                ))}
              </select>
              <label className="check nowrap">
                <input
                  type="checkbox"
                  checked={a.copy}
                  onChange={(e) => setAction(i, { ...a, copy: e.target.checked })}
                />{" "}
                {translate("keep copy")}
              </label>
            </div>
          ) : a.kind === "redirect" ? (
            <div className="row">
              <input
                className={
                  a.addresses.trim() &&
                  a.addresses
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean)
                    .some((address) => !isValidEmail(address))
                    ? "input invalid"
                    : "input"
                }
                placeholder={translate("someone@example.com")}
                aria-label={translate("Forward to")}
                value={a.addresses}
                onChange={(e) => setAction(i, { ...a, addresses: e.target.value })}
              />
              <label className="check nowrap">
                <input
                  type="checkbox"
                  checked={a.keepCopy}
                  onChange={(e) => setAction(i, { ...a, keepCopy: e.target.checked })}
                />{" "}
                {translate("keep copy")}
              </label>
              {!a.addresses.trim() ? (
                <span className="hint" style={{ color: "var(--danger)" }}>
                  {translate("Give the address to forward to.")}
                </span>
              ) : (
                a.addresses
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean)
                  .some((address) => !isValidEmail(address)) && (
                  <span className="hint" style={{ color: "var(--danger)" }}>
                    {translate(
                      "That is not an email address, so the mail this rule matches would never arrive.",
                    )}
                  </span>
                )
              )}
            </div>
          ) : a.kind === "addKeyword" || a.kind === "removeKeyword" ? (
            <input
              className="input"
              placeholder={translate("keyword (e.g. $important, work)")}
              value={a.keyword}
              onChange={(e) => setAction(i, { ...a, keyword: e.target.value })}
            />
          ) : a.kind === "priority" ? (
            <select
              className="select"
              value={a.level}
              onChange={(e) =>
                setAction(i, { ...a, level: e.target.value as typeof a.level })
              }
            >
              <option value="low">{translate("Low")}</option>
              <option value="normal">{translate("Normal")}</option>
              <option value="high">{translate("High")}</option>
            </select>
          ) : a.kind === "reject" ? (
            <input
              className="input"
              placeholder={translate("Reason")}
              value={a.reason}
              onChange={(e) => setAction(i, { ...a, reason: e.target.value })}
            />
          ) : (
            <span />
          )}
          <button
            className="icon-btn sm danger"
            aria-label={translate("Remove action")}
            onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}
            disabled={items.length <= 1}
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" onClick={addAction}>
        <Plus size={14} /> {translate("Add action")}
      </button>
    </Dialog>
  );
}

function actionItems(
  actions: MailRuleActions,
  folders: FolderOption[],
  isNew: boolean,
): MailRuleActionItem[] {
  const items = actionsToItems(actions);
  if (items.length) return items.map((item) => actionValueWithoutId(item, folders));
  if (!isNew) return [];
  return folders[0]
    ? [{ kind: "move", mailboxId: folders[0].id, copy: false }]
    : [{ kind: "markread" }];
}
