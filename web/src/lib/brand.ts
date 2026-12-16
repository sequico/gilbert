/**
 * What this instance calls itself, when nothing has said otherwise yet.
 *
 * The installation document's `branding.appName` (`APP_NAME` for a process with
 * no boot) is the real answer, so it arrives from the server -- on `/api/config`
 * before anybody signs in, and on the session afterwards. This is what stands
 * in until it does, and what stands for good if the request fails: a sign-in
 * form with no name on it would be worse than one with the wrong name.
 *
 * One constant rather than the string written out at each of them, because
 * three copies of a default is how two of them end up stale.
 */
export const DEFAULT_APP_NAME = "Gilbert";

/**
 * The name this session reads, once the session has said one.
 *
 * The same question was asked in four places and answered two ways: three read
 * `appName || DEFAULT_APP_NAME` and one read `?? DEFAULT_APP_NAME`, so an
 * installation that sent an empty string by accident was "Gilbert" on the
 * sign-in page and an empty heading in Settings. An empty string is not a name,
 * so it falls back here, once, for every reader.
 *
 * The session type is structural so a store's `getState()` snapshot and a
 * rendered `session` both fit.
 */
export function appNameFor(
  session: { gilbert?: { appName?: unknown } | null } | null | undefined,
): string {
  const name = session?.gilbert?.appName;
  return typeof name === "string" && name.trim() ? name : DEFAULT_APP_NAME;
}

/**
 * The name, expanded: Gilbert is a backronym, and this is what it stands for.
 *
 * A name rather than a sentence, so it is never translated -- the sign-in form
 * shows it in English beside the logo, while the interface around it may be in
 * any language. It is the one definition: no catalogue carries it and nothing
 * looks it up.
 */
export const ACRONYM_TAGLINE =
  "General-purpose Intelligent Lifecycle Butler for Enterprise Resource Traceability";
