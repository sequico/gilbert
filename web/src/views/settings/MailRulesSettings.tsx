import { errorMessage } from "@gilbert/shared/errors";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
  Wand2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { t } from "@/lib/i18n";
import {
  describeMailRule,
  isValidSenderEntry,
  newMailRule,
  type MailRule,
  type SenderEntry,
} from "@/lib/mailRule";
import { useMail } from "@/store/mail";
import {
  useMailRules,
  type SenderListKind,
} from "@/store/mailRules";
import { confirmDialog } from "@/ui/dialog";
import { Spinner, Switch } from "@/ui/misc";
import { toast } from "@/ui/toast";
import { MailRuleDialog } from "./MailRuleDialog";

export function MailRulesSettings() {
  const rules = useMailRules();
  const mailboxes = useMail((s) => s.mailboxes);
  const mailboxPath = useMail((s) => s.mailboxPath);
  const folders = useMemo(
    () =>
      Object.values(mailboxes)
        .map((m) => ({ id: m.id, path: mailboxPath(m.id) }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    [mailboxes, mailboxPath],
  );
  const [editing, setEditing] = useState<MailRule | null>(null);

  if (rules.loading && !rules.rules.length)
    return <Spinner label={t("Loading…")} />;
  if (rules.error) return <div className="error-box">{rules.error}</div>;

  const folderName = (id: string) => {
    const box = mailboxes[id];
    return box ? mailboxPath(id) : id;
  };

  const reorder = async (id: string, delta: number) => {
    const ids = rules.rules.map((r) => r.id);
    const at = ids.indexOf(id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to]!, ids[at]!];
    try {
      await rules.reorder(ids);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div>
      <p className="hint">
        {t(
          "Rules kept by the server and run for every mail client. They live in the server's managed script together with out of office and the sender lists below.",
        )}
      </p>
      {rules.rules.length === 0 && (
        <div className="empty" style={{ padding: 32 }}>
          <Wand2 size={32} />
          <h3>{t("No filters yet")}</h3>
          <p>
            {t(
              "Create a rule to move newsletters to a folder, flag important senders, or forward mail.",
            )}
          </p>
        </div>
      )}
      {rules.rules.map((rule, i) => (
        <div key={rule.id} className={`rule-card ${rule.isEnabled ? "" : "disabled"}`}>
          <div className="row">
            <Switch
              checked={rule.isEnabled}
              onChange={async (v) => {
                try {
                  await rules.setEnabled(rule.id, v);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            />
            <div
              className="grow"
              style={{ cursor: "pointer", minWidth: 0 }}
              onClick={() => setEditing(rule)}
            >
              <div style={{ fontWeight: 600 }}>{rule.name}</div>
              <div className="hint truncate">
                {describeMailRule(rule, folderName)}
              </div>
            </div>
            <button
              className="icon-btn sm"
              disabled={i === 0}
              aria-label={t("Move up")}
              onClick={() => void reorder(rule.id, -1)}
            >
              <ArrowUp size={16} />
            </button>
            <button
              className="icon-btn sm"
              disabled={i === rules.rules.length - 1}
              aria-label={t("Move down")}
              onClick={() => void reorder(rule.id, 1)}
            >
              <ArrowDown size={16} />
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setEditing(rule)}
            >
              {t("Edit")}
            </button>
            <button
              className="icon-btn sm danger"
              aria-label={t("Delete rule")}
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: t("Delete rule"),
                    confirmLabel: t("Delete"),
                    danger: true,
                  })
                ) {
                  try {
                    await rules.destroyRule(rule.id);
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      ))}
      <div className="row save-bar">
        <button
          className="btn"
          onClick={() =>
            setEditing({
              ...newMailRule(folders[0]?.id),
              position: rules.rules.reduce((max, r) => Math.max(max, r.position), -1) + 1,
            })
          }
        >
          <Plus size={16} /> {t("New rule")}
        </button>
      </div>

      <h2>{t("Blocked senders")}</h2>
      <p className="hint">{t("Blocked senders are moved to Junk Mail.")}</p>
      <SenderListEditor kind="BlockedSender" entries={rules.blocked} />
      <h2>{t("Safe senders")}</h2>
      <p className="hint">{t("Safe senders are never marked as Junk.")}</p>
      <SenderListEditor kind="SafeSender" entries={rules.safe} />

      {editing && (
        <MailRuleDialog
          rule={editing}
          folders={folders}
          onClose={() => setEditing(null)}
          onSave={async (next) => {
            if (next.id) await useMailRules.getState().updateRule(next);
            else await useMailRules.getState().createRule(next);
          }}
        />
      )}
    </div>
  );
}

function SenderListEditor({
  kind,
  entries,
}: {
  kind: SenderListKind;
  entries: SenderEntry[];
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!isValidSenderEntry(value) || busy) return;
    setBusy(true);
    try {
      await useMailRules.getState().addSender(kind, value);
      setValue("");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 24 }}>
      <div className="row mb-16">
        <input
          className="input"
          placeholder={t("Address or @domain")}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            }
          }}
        />
        <button
          className="btn"
          disabled={busy || !isValidSenderEntry(value)}
          onClick={() => void add()}
        >
          {t("Add")}
        </button>
      </div>
      {entries.map((entry) => (
        <div key={entry.id} className="card">
          <div className="card-head">
            <span>{entry.address}</span>
            <span className="spacer" />
            <button
              className="icon-btn sm danger"
              aria-label={t("Remove")}
              title={t("Remove")}
              onClick={async () => {
                try {
                  await useMailRules.getState().removeSender(kind, entry.id);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
