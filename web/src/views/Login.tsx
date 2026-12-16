import { Eye, EyeOff, LogIn } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, apiFetch } from "@/jmap/client";
import { ACRONYM_TAGLINE, DEFAULT_APP_NAME } from "@/lib/brand";
import { currentLanguage, t } from "@/lib/i18n";
import { rememberLoginLanguage } from "@/lib/loginLanguage";
import { DEFAULT_SOURCE_URL } from "@/lib/source";
import { DEVICE_KEYS, deviceKey, storageOf } from "@/lib/storage";
import { APP_VERSION } from "@/lib/version";
import { useSession } from "@/store/session";
import { setInterfaceLanguage } from "@/store/settings";
import { BrandLogo } from "@/ui/BrandLogo";
import { LanguageSelect } from "@/ui/LanguageSelect";

export function LoginPage() {
  const login = useSession((s) => s.login);
  // The AGPL's offer has to reach everyone who interacts with the app over the
  // network, and that includes whoever is looking at this form. The server says
  // where its own source lives, so a modified deployment points at its own.
  const [sourceUrl, setSourceUrl] = useState(DEFAULT_SOURCE_URL);
  /*
   * What this instance calls itself.
   *
   * The name is in the `/api/config` answer, so an instance named in its
   * installation document shows it on the one page a new user meets first.
   *
   * Defaults to Gilbert and stays there if the request fails, because a
   * sign-in form with no name on it would be worse than a wrong one.
   */
  const [appName, setAppName] = useState(DEFAULT_APP_NAME);
  useEffect(() => {
    let live = true;
    apiFetch<{ appName?: unknown; sourceUrl?: unknown }>("/api/config")
      .then((c) => {
        if (!live) return;
        if (typeof c.sourceUrl === "string") setSourceUrl(c.sourceUrl);
        if (typeof c.appName === "string" && c.appName.trim())
          setAppName(c.appName.trim());
      })
      .catch(() => {
        /* the default stands */
      });
    return () => {
      live = false;
    };
  }, []);
  const [username, setUsername] = useState(
    () => storageOf("local")?.getItem(deviceKey(DEVICE_KEYS.lastUser)) ?? "",
  );
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [trustDevice, setTrustDevice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
   * The language in force, held locally so the picker answers the click at
   * once. The form is not keyed on the catalogue, so choosing does not remount
   * it -- but the catalogue itself lands a beat later, and the control should
   * not sit on the old value until it does.
   */
  const [uiLanguage, setUiLanguage] = useState(() => currentLanguage());

  const changeLanguage = (tag: string) => {
    setUiLanguage(tag);
    /* Held for the account, and applied now so the form itself turns. */
    rememberLoginLanguage(tag);
    setInterfaceLanguage(tag);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username || !password) return;
    setBusy(true);
    setError(null);
    try {
      // No two-factor code: the field is not on this form until the flow works
      // end to end, and the server treats an absent code as none given.
      await login(username.trim(), password, "", trustDevice);
      if (trustDevice) {
        try {
          storageOf("local")?.setItem(deviceKey(DEVICE_KEYS.lastUser), username.trim());
        } catch {
          /* The remembered name is a convenience: a store that refuses a write
             (a full quota, a private window) is not a failed sign-in. */
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "invalid_credentials") {
          setError(t("Invalid username or password."));
        } else if (err.code === "rate_limited")
          setError(t("Too many attempts. Please wait a few minutes and try again."));
        else setError(err.message || t("Could not sign in."));
      } else setError(t("Network error. Please check your connection."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="logo">
          <BrandLogo width={120} height={150} />
          {/* The name, expanded: a name rather than a sentence, so it is not
              translated and no catalogue carries it. */}
          <p className="tagline notranslate" translate="no">
            {ACRONYM_TAGLINE}
          </p>
          {/* Picked before the account is known. The form is not keyed on the
              catalogue, so this turns the page in place with whatever has been
              typed still there. */}
          <LanguageSelect
            id="login-language"
            value={uiLanguage}
            onChange={changeLanguage}
          />
        </div>
        {error && (
          <div className="error-box mb-16" role="alert">
            {error}
          </div>
        )}
        <div className="field">
          <label htmlFor="u">{t("Email or username")}</label>
          <input
            id="u"
            className="input"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="p">{t("Password")}</label>
          <div className="pw-wrap">
            <input
              id="p"
              className="input"
              type={showPw ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{ paddingRight: 40 }}
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowPw((v) => !v)}
              aria-label={showPw ? t("Hide password") : t("Show password")}
              tabIndex={-1}
            >
              {showPw ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>
        <label className="check" style={{ marginBottom: 4 }}>
          <input
            type="checkbox"
            checked={trustDevice}
            onChange={(e) => setTrustDevice(e.target.checked)}
          />
          <span>{t("This is my own device")}</span>
        </label>
        <p className="hint" style={{ marginBottom: 12 }}>
          {trustDevice
            ? t(
                "Stay signed in, and keep settings and recent addresses on this computer.",
              )
            : t(
                "Signed out after 5 minutes of inactivity, and nothing is kept on this computer. Leave this unticked on a shared or public one.",
              )}
        </p>
        <button
          className="btn btn-primary btn-lg btn-block"
          type="submit"
          disabled={busy}
        >
          {busy ? (
            <span className="spinner" style={{ borderTopColor: "#fff" }} />
          ) : (
            <LogIn size={18} />
          )}
          {busy ? t("Signing in…") : t("Sign in")}
        </button>
        <p className="foot">
          {/*
            The version sits directly above the source link on purpose: the
            AGPL's offer is for the source of *this* build, and naming the
            build is what makes that offer something a person can act on. It
            also means a bug report can name the build without anyone having
            to sign in to find it.

            One <p> with a break rather than two: .foot carries a 20px
            margin-top, which a second paragraph would repeat as a gap.
          */}
          <span className="notranslate" translate="no">
            {appName} v{APP_VERSION}
          </span>
          <br />
          <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
            {t("AGPL-3.0 source")}
          </a>
        </p>
      </form>
    </div>
  );
}
