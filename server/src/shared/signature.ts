/**
 * The signature every mail client writes, and how it is put on a body — one
 * definition, both tiers.
 *
 * The composer appends a signature when a message is written; the agent
 * appends the group's own signature when it prepares a draft or sends on the
 * group's behalf. Those are the same rule, so
 * they are the same function: a group's footer must not depend on which of
 * the two wrote the mail.
 *
 * The delimiter is the convention every client has used since Usenet — a line
 * holding dash dash space — and it is what lets the reader's client hide the
 * block. `/^-- $/` is what the other end's signature stripper looks for.
 */

export const SIGNATURE_SEPARATOR = "-- ";

/**
 * The conservative cap on an identity's signature, in the bytes the mail server
 * counts.
 *
 * Stalwart capped a signature at 2047 UTF-8 bytes through 1.2.1; from 1.2.2 the
 * limit is `maxSignatureSize`, defaulting to 100 KB, but the server does not
 * publish the configured value to JMAP clients and this product still supports
 * 1.0, where the fixed cap applies. Keeping the 2047-byte form works on every
 * supported server; one number for both tiers so the editor shows the count and
 * the proxy refuses what the editor would have warned about.
 */
export const SIGNATURE_LIMIT = 2047;

/** The length of a string in the UTF-8 bytes an identity's signature is capped in. */
export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * A plain-text signature on the end of a body.
 *
 * Two newlines, then the delimiter line, then the signature itself.
 */
export function textSignatureBlock(signature: string | null | undefined): string {
  if (!signature) return "";
  return `\n\n${SIGNATURE_SEPARATOR}\n${signature}`;
}

/**
 * The same signature in an HTML body.
 *
 * The delimiter is the same line — `SIGNATURE_SEPARATOR`, which is what the
 * reader's client hides the block by — and only the markup around it differs,
 * so it is written from the one constant rather than spelled again. The
 * caller passes the signature already rendered: it is the site that knows
 * whether the identity holds text or markup, and where the newlines inside it
 * become line breaks.
 */
export function htmlSignatureBlock(signatureHtml: string | null | undefined): string {
  if (!signatureHtml) return "";
  return `<br>${SIGNATURE_SEPARATOR}<br>${signatureHtml}`;
}

/**
 * Where an over-sized signature is stored, and under what name.
 *
 * Stalwart caps an identity's signature at 2 KB, so a longer one is written to
 * the account's own Files and the identity carries a marker naming the blob.
 * The **name** is the one thing two writers must agree on: the administrator's
 * route writes another account's signature (`server/src/identityAdmin.ts`) and
 * the person's own client writes their own (`web/src/lib/signatureImages.ts`).
 * Named twice, a change to one left the other's saves beside the first.
 */
export function signatureFileName(identityId: string): string {
  const safe = identityId.replace(/[^A-Za-z0-9._-]/g, "_");
  return `signature-${safe || "default"}.html`;
}
