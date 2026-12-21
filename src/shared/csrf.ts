/**
 * Public forms work in frames that block third-party cookies.
 * A signed-in form also proves which session opened the page.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { verifySignedValue } from "#crypto/signed-value.ts";
import { base64ToBase64Url, generateSecureToken } from "#crypto/utils.ts";
import { t } from "#i18n";
import { nowSeconds } from "#shared/now.ts";
import {
  getCurrentCsrfToken,
  writeRequestField,
} from "#shared/request-context.ts";

const SIGNED_PREFIX = "s1.";
const DEFAULT_MAX_AGE_S = 3600; // 1 hour

/** Default message for invalid/expired CSRF form submissions (request-scoped). */
export const csrfInvalidFormMessage = (): string => t("error.csrf_invalid");

/* jscpd:ignore-start -- one-line signed-token template coincidence */
const buildMessage = (timestamp: string, nonce: string): string =>
  `${SIGNED_PREFIX}${timestamp}.${nonce}`;
/* jscpd:ignore-end */

/** Only the HMAC input includes the session secret. The form never does. */
const signatureInput = (message: string, sessionToken?: string): string =>
  sessionToken === undefined ? message : `${message}.${sessionToken}`;

export const signCsrfToken = async (sessionToken?: string): Promise<string> => {
  const timestamp = String(nowSeconds());
  const nonce = generateSecureToken();
  const message = buildMessage(timestamp, nonce);
  const input = signatureInput(message, sessionToken);
  const hmac = base64ToBase64Url(await hmacHash(input));
  const token = `${message}.${hmac}`;
  writeRequestField("csrfToken", token);
  return token;
};

export { getCurrentCsrfToken };
/** Verify a signed CSRF token's signature and expiry */
export const verifySignedCsrfToken = async (
  token: string,
  {
    maxAge = DEFAULT_MAX_AGE_S,
    sessionToken,
  }: { maxAge?: number | undefined; sessionToken?: string | undefined } = {},
): Promise<boolean> => {
  if (!token.startsWith(SIGNED_PREFIX)) return false;

  const withoutPrefix = token.slice(SIGNED_PREFIX.length);
  const parts = withoutPrefix.split(".");
  if (parts.length !== 3) return false;

  const timestampStr = parts[0];
  const nonce = parts[1];
  const providedHmac = parts[2];
  if (!timestampStr || !nonce || !providedHmac) return false;

  return verifySignedValue(
    timestampStr,
    providedHmac,
    // Valid for `maxAge` seconds after issue, rejecting future timestamps
    // beyond 60s of clock-skew slack.
    (timestamp, nowS) => nowS - timestamp <= maxAge && timestamp - nowS <= 60,
    () => signatureInput(buildMessage(timestampStr, nonce), sessionToken),
  );
};
