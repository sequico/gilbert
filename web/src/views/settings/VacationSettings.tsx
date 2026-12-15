import { errorMessage } from "@gilbert/shared/errors";
import { useEffect, useRef, useState } from "react";
import { CAP, client } from "@/jmap/client";
import { fromInputDateTime, toInputDateTime, toUTCDate } from "@/lib/dates";
import { t } from "@/lib/i18n";
import { useMail } from "@/store/mail";
import { useSieve } from "@/store/sieve";
import { DateTimeField } from "@/ui/datefield";
import { Switch } from "@/ui/misc";
import { toast } from "@/ui/toast";

export function VacationSettings() {
  const vacation = useMail((s) => s.vacation);
  const vacationError = useMail((s) => s.vacationError);
  const load = useMail((s) => s.loadVacation);
  const save = useMail((s) => s.saveVacation);
  /*
   * On Stalwart 1.0 out of office reads as off while it replies through the
   * filter script, so the filters are asked as well.
   */
  const viaFilters = useSieve((s) => s.vacationRunsThroughFilters());
  const [enabled, setEnabled] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const enabledTouched = useRef(false);
  const available = client.hasCapability(CAP.vacation);

  useEffect(() => {
    void load();
    if (!useSieve.getState().accountId) void useSieve.getState().init();
  }, [load]);
  useEffect(() => {
    if (!vacation) return;
    setSubject(vacation.subject ?? "");
    setBody(vacation.textBody ?? "");
    setFrom(vacation.fromDate ? toInputDateTime(new Date(vacation.fromDate)) : "");
    setTo(vacation.toDate ? toInputDateTime(new Date(vacation.toDate)) : "");
    enabledTouched.current = false;
    setEnabled(vacation.isEnabled || viaFilters);
    // `viaFilters` is read for the seed only; a later change is handled below
    // without overwriting a toggle the person has already made.
  }, [vacation]);
  useEffect(() => {
    if (!vacation || enabledTouched.current || !viaFilters) return;
    setEnabled(true);
  }, [vacation, viaFilters]);

  if (!available)
    return (
      <div>
        <h1>{t("Out of office")}</h1>
        <p className="lead">
          {t("Vacation responses are not available for this account.")}
        </p>
      </div>
    );

  /*
   * A form whose values could not be read is not a form showing "off".
   *
   * The effect above seeds every field from `vacation` and leaves them at their
   * defaults when there is none — so a read that failed drew the page as an
   * account with no out-of-office response, complete with a Save button that
   * would write that emptiness over whatever the account is really answering
   * with. The form is not offered until the state is known, and the retry is
   * right here because a reader who wants to look has nothing else to do.
   */
  if (vacationError)
    return (
      <div>
        <h1>{t("Out of office")}</h1>
        <p className="lead">
          {t(
            "Whether this account is answering with an out-of-office message could not be read: {error}. Nothing here has been changed, and saving is not offered until it can be.",
            { error: vacationError },
          )}
        </p>
        <button className="btn" onClick={() => void load()}>
          {t("Retry")}
        </button>
      </div>
    );

  const submit = async () => {
    if (
      from &&
      to &&
      fromInputDateTime(to).getTime() <= fromInputDateTime(from).getTime()
    ) {
      toast.error(t("“Ends” must be after “Starts”."));
      return;
    }
    setBusy(true);
    try {
      await save({
        isEnabled: enabled,
        subject: subject || null,
        textBody: body || null,
        htmlBody: null,
        fromDate: from ? toUTCDate(fromInputDateTime(from)) : null,
        toDate: to ? toUTCDate(fromInputDateTime(to)) : null,
      });
      toast.success(enabled ? t("Auto-reply is on") : t("Auto-reply saved"));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h1>{t("Out of office")}</h1>
      <p className="lead">
        {t(
          "Automatically reply to people who email you while you're away. Each sender gets at most one reply.",
        )}
      </p>
      <Switch
        checked={enabled}
        onChange={(v) => {
          enabledTouched.current = true;
          setEnabled(v);
        }}
        label={t("Auto-reply enabled")}
      />
      <div className="field-row mt-16">
        <div className="field">
          <label>{t("Starts (optional)")}</label>
          <DateTimeField aria-label={t("Starts")} value={from} onChange={setFrom} />
        </div>
        <div className="field">
          <label>{t("Ends (optional)")}</label>
          <DateTimeField aria-label={t("Ends")} value={to} onChange={setTo} />
        </div>
      </div>
      <div className="field">
        <label>{t("Subject")}</label>
        <input
          className="input"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t("Out of office")}
        />
      </div>
      <div className="field">
        <label>{t("Message")}</label>
        <textarea
          className="textarea"
          rows={7}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t(
            "Thanks for your message. I'm away until … and will reply when I'm back.",
          )}
        />
      </div>
      <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
        {t("Save")}
      </button>
    </div>
  );
}
