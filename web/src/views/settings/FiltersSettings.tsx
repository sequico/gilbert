import { errorMessage } from "@gilbert/shared/errors";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Code,
  GripVertical,
  Plus,
  Trash2,
  Wand2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SieveScript } from "@/jmap/types";
import { t, tNode } from "@/lib/i18n";
import { SIEVE_RULE_MIME } from "@/lib/mime";
import {
  describeRule,
  isManagedScript,
  isServerScript,
  newRule,
  reorderRules,
  rulesToSieve,
  type SieveRule,
  upsertRule,
} from "@/lib/sieve";
import { confirmLeaveUnsaved, useUnsavedChanges } from "@/lib/unsavedChanges";
import { useMail } from "@/store/mail";
import { useMailRules } from "@/store/mailRules";
import { useSieve } from "@/store/sieve";
import { confirmDialog, promptDialog } from "@/ui/dialog";
import { Spinner, Switch } from "@/ui/misc";
import { toast } from "@/ui/toast";
import { SieveScriptList } from "@/views/sieve/SieveScriptList";
import { SieveScriptPanel } from "@/views/sieve/SieveScriptPanel";
import { saveAndApply } from "../mail/FilterFromMessage";
import { MailRulesSettings } from "./MailRulesSettings";
import { RuleDialog } from "./RuleDialog";

type FilterTab = "rules" | "mail" | "scripts";

export function FiltersSettings() {
  const sieve = useSieve();
  const mailRules = useMailRules();
  const [chosen, setChosen] = useState<FilterTab | null>(null);
  const tab: FilterTab = chosen ?? (mailRules.available ? "mail" : "rules");
  /*
   * Switching tabs unmounts the editor you were in, which is a way of losing
   * work that never leaves the page and so never reaches the router's guard.
   * Ask here for the same reason navigation asks.
   */
  const switchTab = (next: FilterTab) => {
    if (next === tab) return;
    void confirmLeaveUnsaved().then((ok) => {
      if (ok) setChosen(next);
    });
  };
  useEffect(() => {
    void useMailRules.getState().init();
  }, []);
  useEffect(() => {
    if (sieve.available && !sieve.scripts.length && !sieve.loading) void sieve.load();
  }, [sieve.available]);

  if (!mailRules.probed && sieve.available) {
    return (
      <div>
        <h1>{t("Filters & rules")}</h1>
        <p className="lead">
          {t(
            "Sort incoming mail automatically. Rules run on the server, so they work for every client you use.",
          )}
        </p>
        <Spinner />
      </div>
    );
  }
  if (!sieve.available && !mailRules.available) {
    return (
      <div>
        <h1>{t("Filters & rules")}</h1>
        <p className="lead">{t("Filters are not available for this account.")}</p>
      </div>
    );
  }

  return (
    <div>
      <h1>{t("Filters & rules")}</h1>
      <p className="lead">
        {t(
          "Sort incoming mail automatically. Rules run on the server, so they work for every client you use.",
        )}
      </p>
      <div className="view-switch" style={{ marginBottom: 16 }}>
        {sieve.available && (
          <button
            className={tab === "rules" ? "active" : ""}
            onClick={() => switchTab("rules")}
          >
            <Wand2 size={15} /> {t("Rules")}
          </button>
        )}
        {mailRules.available && (
          <button
            className={tab === "mail" ? "active" : ""}
            onClick={() => switchTab("mail")}
          >
            <Wand2 size={15} /> {t("Mail rules")}
          </button>
        )}
        {sieve.available && (
          <button
            className={tab === "scripts" ? "active" : ""}
            onClick={() => switchTab("scripts")}
          >
            <Code size={15} /> {t("Scripts (advanced)")}
          </button>
        )}
      </div>
      {tab === "mail" && mailRules.available ? (
        <MailRulesSettings />
      ) : sieve.loading && !sieve.scripts.length ? (
        <Spinner />
      ) : tab === "scripts" ? (
        <ScriptsEditor />
      ) : (
        <RulesEditor />
      )}
    </div>
  );
}

function RulesEditor() {
  const sieve = useSieve();
  const { script, rules, content, damage } = sieve.rules();
  const [local, setLocal] = useState<SieveRule[] | null>(null);
  const [editing, setEditing] = useState<SieveRule | null>(null);
  const [saving, setSaving] = useState(false);
  const list = local ?? rules ?? [];
  const dirty = local !== null;
  const inbox = useMail((s) => {
    const id = s.roleId("inbox");
    return id ? s.mailboxes[id] : undefined;
  });
  /** The rule being dragged, the one armed to be, and where a drop would land. */
  const [dragId, setDragId] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; below: boolean } | null>(null);
  /**
   * The same id as `dragId`, kept synchronously: the first dragover can arrive
   * before React has re-rendered with the state, and a stale read there draws a
   * drop line on the card being dragged.
   */
  const dragging = useRef<string | null>(null);
  const endDrag = () => {
    dragging.current = null;
    setDragId(null);
    setArmed(null);
    setOver(null);
  };
  /** Which half of the card the pointer is over decides which side of it the rule lands. */
  const isBelow = (el: HTMLElement, y: number) => {
    const b = el.getBoundingClientRect();
    return y > b.top + b.height / 2;
  };
  /** The script that is actually running, which may not be the one being edited. */
  const activeScript =
    sieve.scripts.find((s) => s.isActive && !isServerScript(s)) ?? null;
  const switchedOff = sieve.filtersSwitchedOff();
  /*
   * Warn when saving rules changes which script runs: the editor writes the
   * managed script, and a save activates it, silently retiring the live one.
   * `rules()` prefers the script named gilbert, so it cannot see the case that
   * matters -- a hand-written script running while the managed one sits
   * inactive -- which is why the active script is compared here instead.
   */
  const activeIsOther = Boolean(
    activeScript &&
      script &&
      (activeScript.id !== script.id || (script.isActive && script.name !== "gilbert")),
  );

  const save = async (next: SieveRule[]): Promise<boolean> => {
    setSaving(true);
    try {
      await sieve.saveRules(next);
      setLocal(null);
      toast.success(t("Filters saved"));
      return true;
    } catch (err) {
      toast.error(t("Could not save filters: {error}", { error: errorMessage(err) }));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Before the early returns below: a hook cannot be skipped, and the branches
  // they guard have nothing pending anyway.
  useUnsavedChanges({
    dirty,
    message: t("Your filter rules have changes that have not been saved."),
    save: () => save(list),
    discard: () => setLocal(null),
  });

  // Before the hand-written branch: a script that arrived in part is not a
  // script someone chose to write themselves, and the way out of it is a reload
  // rather than the "start with rules" button below, which would write over it.
  if (damage) {
    return (
      <div className="warn-box">
        <div className="row gap-8" style={{ marginBottom: 8 }}>
          <AlertTriangle size={18} />{" "}
          <b>{t("Only part of your filter script arrived.")}</b>
        </div>
        <p style={{ margin: "0 0 8px" }}>
          {t(
            "It {damage}, so the rules in it can't be shown or edited — saving what did arrive would write it back over the rest. Reload the page to try again. Your rules are still on the server; nothing here has changed them.",
            { damage },
          )}
        </p>
        <button className="btn" onClick={() => window.location.reload()}>
          {t("Reload")}
        </button>
      </div>
    );
  }

  if (rules === null) {
    return (
      <div className="warn-box">
        <div className="row gap-8" style={{ marginBottom: 8 }}>
          <AlertTriangle size={18} />{" "}
          <b>
            {t("Your active script “{name}” was written by hand.", {
              name: script?.name ?? "",
            })}
          </b>
        </div>
        <p style={{ margin: "0 0 8px" }}>
          {tNode(
            "The visual rule editor only manages scripts it created. You can edit the script in the {tab} tab, or start fresh with rules (the existing script will be kept but deactivated).",
            { tab: <b>{t("Scripts")}</b> },
          )}
        </p>
        <button
          className="btn"
          onClick={async () => {
            if (
              await confirmDialog({
                title: t("Switch to rules?"),
                message: t(
                  "“{name}” will be deactivated (not deleted) and a new “gilbert” script will take over.",
                  { name: script?.name ?? "" },
                ),
                confirmLabel: t("Continue"),
              })
            )
              void save([]);
          }}
        >
          {t("Start with rules")}
        </button>
      </div>
    );
  }

  return (
    <div>
      {switchedOff && (
        <div className="warn-box mb-16">
          <div className="row gap-8" style={{ marginBottom: 8 }}>
            <AlertTriangle size={18} /> <b>{t("Your filters are switched off.")}</b>
          </div>
          <p style={{ margin: "0 0 8px" }}>
            {t(
              "Out of office or the server's mail rules were changed somewhere else, and that turned your filters off. Turn them back on and both keep working.",
            )}
          </p>
          <button className="btn" disabled={saving} onClick={() => void save(list)}>
            {t("Turn filters back on")}
          </button>
        </div>
      )}
      {activeIsOther && (
        <div className="warn-box mb-16">
          {t(
            "Another script (“{name}”) is active. Saving rules here will activate the “gilbert” script instead.",
            { name: activeScript?.name ?? script?.name ?? "" },
          )}
        </div>
      )}
      {list.length === 0 && (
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
      {list.map((r, i) => (
        <div
          key={r.id}
          className={`rule-card ${r.enabled ? "" : "disabled"} ${dragId === r.id ? "dragging" : ""} ${over?.id === r.id ? (over.below ? "drop-below" : "drop-above") : ""}`}
          draggable={armed === r.id}
          onDragStart={(e) => {
            e.dataTransfer.setData(SIEVE_RULE_MIME, r.id);
            e.dataTransfer.effectAllowed = "move";
            dragging.current = r.id;
            setDragId(r.id);
          }}
          onDragEnd={endDrag}
          onDragOver={(e) => {
            if (
              !e.dataTransfer.types.includes(SIEVE_RULE_MIME) ||
              dragging.current === r.id
            )
              return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const below = isBelow(e.currentTarget, e.clientY);
            if (over?.id !== r.id || over.below !== below) setOver({ id: r.id, below });
          }}
          onDragLeave={() => setOver((o) => (o?.id === r.id ? null : o))}
          onDrop={(e) => {
            e.preventDefault();
            const from = e.dataTransfer.getData(SIEVE_RULE_MIME);
            if (from)
              setLocal(
                reorderRules(list, from, r.id, isBelow(e.currentTarget, e.clientY)),
              );
            endDrag();
          }}
        >
          <div className="row">
            <span
              className="drag-handle"
              title={t("Drag to reorder")}
              aria-hidden="true"
              onPointerDown={() => setArmed(r.id)}
              onPointerUp={() => setArmed(null)}
            >
              <GripVertical size={16} />
            </span>
            <Switch
              checked={r.enabled}
              onChange={(v) =>
                setLocal(list.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)))
              }
            />
            <div
              className="grow"
              style={{ cursor: "pointer", minWidth: 0 }}
              onClick={() => setEditing(r)}
            >
              <div style={{ fontWeight: 600 }}>{r.name}</div>
              <div className="hint truncate">{describeRule(r)}</div>
            </div>
            <button
              className="icon-btn sm"
              disabled={i === 0}
              aria-label={t("Move up")}
              onClick={() => {
                const n = [...list];
                [n[i - 1], n[i]] = [n[i]!, n[i - 1]!];
                setLocal(n);
              }}
            >
              <ArrowUp size={16} />
            </button>
            <button
              className="icon-btn sm"
              disabled={i === list.length - 1}
              aria-label={t("Move down")}
              onClick={() => {
                const n = [...list];
                [n[i + 1], n[i]] = [n[i]!, n[i + 1]!];
                setLocal(n);
              }}
            >
              <ArrowDown size={16} />
            </button>
            <button
              className="icon-btn sm danger"
              aria-label={t("Delete rule")}
              onClick={() => setLocal(list.filter((x) => x.id !== r.id))}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      ))}
      {/*
       * Pinned, because with more than a screenful of rules this bar is the
       * only thing saying there is unsaved work, and below the fold it would
       * be missed.
       */}
      <div className="row save-bar">
        <button className="btn" onClick={() => setEditing(newRule())}>
          <Plus size={16} /> {t("New rule")}
        </button>
        <span className="spacer" />
        {dirty && <span className="unsaved">{t("Unsaved changes")}</span>}
        {dirty && (
          <button className="btn btn-ghost" onClick={() => setLocal(null)}>
            {t("Discard changes")}
          </button>
        )}
        <button
          className="btn btn-primary"
          disabled={!dirty || saving}
          onClick={() => void save(list)}
        >
          {saving ? t("Saving…") : t("Save filters")}
        </button>
      </div>
      {content && (
        <details style={{ marginTop: 20 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>
            {t("Preview generated Sieve script")}
          </summary>
          <pre
            className="code notranslate"
            translate="no"
            style={{ minHeight: 120, marginTop: 8 }}
          >
            {rulesToSieve(list, { include: sieve.include() })}
          </pre>
        </details>
      )}
      {editing && (
        <RuleDialog
          rule={editing}
          onClose={() => setEditing(null)}
          applyMailbox={inbox ? { id: inbox.id, name: inbox.name } : null}
          onSave={(r, applyNow) => {
            setEditing(null);
            if (applyNow && inbox) {
              // Save immediately so the rule is live, then apply it to the Inbox.
              // saveAndApply takes the list as it stands now: an edited rule keeps its place.
              setLocal(null);
              void saveAndApply(r, list, inbox.id);
            } else setLocal(upsertRule(list, r));
          }}
        />
      )}
    </div>
  );
}

function ScriptsEditor() {
  const sieve = useSieve();
  const [sel, setSel] = useState<SieveScript | null>(null);
  const [content, setContent] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);
  /**
   * What was in the editor when it opened, so "has this been touched" is a
   * comparison rather than a flag every edit path has to remember to set.
   * `null` means the editor is closed and there is nothing to compare.
   */
  const [opened, setOpened] = useState<{ name: string; content: string } | null>(null);
  const dirty = opened !== null && (name !== opened.name || content !== opened.content);

  const start = (scriptName: string, source: string) => {
    setName(scriptName);
    setContent(source);
    setOpened({ name: scriptName, content: source });
  };

  const close = () => {
    setSel(null);
    setName("");
    setContent("");
    setOpened(null);
    setValidation(null);
  };

  const open = async (s: SieveScript | null) => {
    setSel(s);
    setValidation(null);
    if (s) start(s.name, await sieve.getContent(s.id));
    else start("", 'require ["fileinto"];\n\n');
  };

  /** The personal tab's own preflight: it asks before saving, not on save. */
  async function validate() {
    setBusy(true);
    try {
      const err = await sieve.validate(content);
      setValidation(err);
      if (!err) toast.success(t("Script is valid"));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const save = async (activate: boolean): Promise<boolean> => {
    if (!name.trim()) {
      toast.error(t("Script name is required"));
      return false;
    }
    setBusy(true);
    try {
      const err = await sieve.validate(content);
      setValidation(err);
      if (err) {
        toast.error(t("Script has errors"));
        return false;
      }
      await sieve.saveScript(sel?.id ?? null, name.trim(), content, activate);
      toast.success(t("Script saved"));
      // All the way closed, back to the list. Clearing only `sel` left the
      // editor up -- it is shown whenever there is a name or a body -- but with
      // the name unlocked, so saving a second time created a duplicate script
      // rather than updating the one just written.
      close();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // A hand-written script is the worst thing here to lose, and leaving the
  // page would take it without asking.
  useUnsavedChanges({
    dirty,
    message: t("Your Sieve script has changes that have not been saved."),
    // Whether this script is the active one is not this dialog's question to
    // reopen, so the save it offers leaves that exactly as it found it.
    save: () => save(false),
    discard: close,
  });

  // One question, asked once: the editor is up exactly while a script is open
  // in it. Reading that off the name and body instead would leave the form up
  // after a save, since a saved script still has both.
  if (opened !== null) {
    return (
      <SieveScriptPanel
        form={{
          name,
          setName,
          nameLocked: Boolean(sel),
          content,
          setContent,
          dirty,
          busy,
          // The plain save leaves "which script is active" alone, which the
          // dialog offering it promises.
          onSave: () => void save(false),
          onSaveActivate: () => void save(true),
          onClose: close,
          onValidate: () => void validate(),
          validation,
        }}
      />
    );
  }

  return (
    <div>
      <p className="hint">
        {t(
          "Advanced: manage raw Sieve scripts. Only one script can be active at a time.",
        )}
      </p>
      <SieveScriptList
        scripts={sieve.scripts.map((s) =>
          isServerScript(s)
            ? {
                ...s,
                readOnly: true,
                description: isManagedScript(s)
                  ? t(
                      "Compiled by the server from your rules and away reply. It is kept on by including it from a script of your own.",
                    )
                  : t(
                      "Written by the server for out of office. It is kept on while out of office is enabled.",
                    ),
              }
            : s,
        )}
        onEdit={(s) => void open(s)}
        // A person's own filters hold one active script, so arming any of them
        // disarms the rest: `null` is what the store means by "none active".
        onToggle={async (s) => {
          await sieve.activate(s.isActive ? null : s.id);
        }}
        onDelete={async (s) => {
          await sieve.destroy(s.id);
        }}
      />
      <button
        className="btn"
        onClick={async () => {
          const n = await promptDialog({
            title: t("New script"),
            placeholder: t("Script name"),
          });
          if (n) start(n, 'require ["fileinto"];\n\n');
        }}
      >
        <Plus size={16} /> {t("New script")}
      </button>
    </div>
  );
}
