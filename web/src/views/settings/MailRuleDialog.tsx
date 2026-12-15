import { errorMessage } from "@gilbert/shared/errors";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Id } from "@/jmap/types";
import { isValidEmail } from "@/lib/address";
import { t as translate } from "@/lib/i18n";
import {
  actionsToItems,
  conditionTypeLabel,
  itemsToActions,
  newMailRuleCondition,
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
  const initialMode = rule.conditions.matchAny.length
    ? "matchAny"
    : rule.conditions.matchNone.length
      ? "matchNone"
      : "matchAll";
  const [mode, setMode] = useState<"matchAll" | "matchAny" | "matchNone">(
    initialMode as "matchAll" | "matchAny" | "matchNone",
  );
  const [conditions, setConditions] = useState<MailRuleConditions>(() => ({
    matchAll: [...rule.conditions.matchAll],
    matchAny: [...rule.conditions.matchAny],
    matchNone: [...rule.conditions.matchNone],
  }));
  const [items, setItems] = useState<MailRuleActionItem[]>(() =>
    actionItems(rule.actions, folders, !rule.id),
  );
  const [busy, setBusy] = useState(false);

  const list = conditions[mode];
  const setList = (next: MailRuleCondition[]) =>
    setConditions((c) => ({ ...c, [mode]: next }));
  const setCondition = (i: number, next: MailRuleCondition) =>
    setList(list.map((c, j) => (j === i ? next : c)));
  const setAction = (i: number, next: MailRuleActionItem) =>
    setItems((xs) => xs.map((x, j) => (j === i ? next : x)));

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

  const submit = async () => {
    setBusy(true);
    try {
      const next: MailRule = {
        ...rule,
        name: name.trim(),
        conditions,
        actions: itemsToActions(items, rule.actions),
      };
      await onSave(next);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const addAction = () =>
    setItems((xs) => [
      ...xs,
      newActionItem(folders[0] ? "move" : "markread", folders),
    ]);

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
          {nameMissing && (
            <span className="hint" style={{ color: "var(--danger)" }}>
              {translate("Give the rule a name before it can be saved.")}
            </span>
          )}
          <button
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={busy || nameMissing || invalidRedirect || missingRedirect}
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
        <select
          className="select"
          style={{ width: "auto" }}
          value={mode}
          onChange={(e) => {
            const next = e.target.value as "matchAll" | "matchAny" | "matchNone";
            if (next === mode) return;
            setConditions((c) => ({
              ...c,
              [mode]: [],
              [next]: [...c[next], ...c[mode]],
            }));
            setMode(next);
          }}
        >
          <option value="matchAll">{translate("all of the following match")}</option>
          <option value="matchAny">{translate("any of the following match")}</option>
          <option value="matchNone">{translate("none of the following match")}</option>
        </select>
      </div>
      {list.map((c, i) => {
        const key = conditionKey(c);
        const address = isAddress(c);
        const text = isText(c);
        const op =
          isAddress(c) || text || c["@type"] === "Header"
            ? (c as { operator: string }).operator
            : "";
        return (
          <div
            key={i}
            className={`rule-row${c["@type"] === "Header" ? " named-header" : ""}`}
          >
            <select
              className="select"
              value={key}
              onChange={(e) =>
                setCondition(i, newMailRuleCondition(e.target.value))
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
                <option value="other">{c["@type"]}</option>
              )}
            </select>
            {c["@type"] === "Header" && (
              <input
                className="input"
                placeholder={translate("Header name")}
                aria-label={translate("Header name")}
                value={c.header}
                onChange={(e) => setCondition(i, { ...c, header: e.target.value })}
              />
            )}
            {c["@type"] === "Importance" ? (
              <>
                <select
                  className="select"
                  value={c.level}
                  onChange={(e) =>
                    setCondition(i, {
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
            ) : c["@type"] === "SizeOver" || c["@type"] === "SizeUnder" ? (
              <>
                <select
                  className="select"
                  value={c["@type"] === "SizeOver" ? "over" : "under"}
                  onChange={(e) =>
                    setCondition(i, {
                      "@type": e.target.value === "over" ? "SizeOver" : "SizeUnder",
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
                      setCondition(i, {
                        ...c,
                        kilobytes: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                  />
                  <span className="muted">{translate("KB")}</span>
                </div>
              </>
            ) : address || text || c["@type"] === "Header" ? (
              <>
                <select
                  className="select"
                  value={op}
                  onChange={(e) =>
                    setCondition(i, { ...c, operator: e.target.value } as MailRuleCondition)
                  }
                >
                  <option value="contains">{translate("contains")}</option>
                  <option value="is">{translate("is")}</option>
                  <option value="matches">
                    {translate("matches (wildcards * ?)")}
                  </option>
                  {address && <option value="domain">{translate("domain")}</option>}
                </select>
                <input
                  className="input"
                  placeholder={translate("Value")}
                  value={valueOf(c)}
                  onChange={(e) => setCondition(i, withValue(c, e.target.value))}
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
              onClick={() => setList(list.filter((_, j) => j !== i))}
            >
              <Trash2 size={16} />
            </button>
          </div>
        );
      })}
      <button
        className="btn btn-ghost btn-sm"
        onClick={() => setList([...list, newMailRuleCondition("from")])}
      >
        <Plus size={14} /> {translate("Add condition")}
      </button>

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
            <option value="markread">{translate("Mark as read")}</option>
            <option value="star">{translate("Star")}</option>
            <option value="addKeyword">{translate("Add label / keyword")}</option>
            <option value="removeKeyword">
              {translate("Remove label / keyword")}
            </option>
            <option value="redirect">{translate("Forward to")}</option>
            <option value="priority">{translate("Priority")}</option>
            <option value="discard">{translate("Delete")}</option>
            <option value="reject">{translate("Reject with message")}</option>
            <option value="stop">{translate("Stop processing more rules")}</option>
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
