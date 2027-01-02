// effects: pure
import * as v from "valibot";
import { isSecureMode } from "#shared/config.ts";
import type { Flash } from "#shared/flash/context.ts";
import type { FlashLevel } from "#shared/flash/fields.ts";
import { SESSION_MAX_AGE_S } from "#shared/limits.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { decodeUriComponentOrNull } from "#shared/url-safety.ts";
import { parseOrNull, parserFor } from "#shared/validation/parse.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

const secureAttribute = (): string => (isSecureMode() ? "; Secure" : "");

const formatCookie = (name: string, value: string, maxAge: number): string =>
  `${name}=${value}; HttpOnly${secureAttribute()}; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

export const getSessionCookieName = (): string =>
  isSecureMode() ? "__Host-session" : "session";

export const buildSessionCookie = (
  token: string,
  options?: { maxAge?: number },
): string =>
  formatCookie(
    getSessionCookieName(),
    token,
    options?.maxAge ?? SESSION_MAX_AGE_S,
  );

export const clearSessionCookie = (): string =>
  formatCookie(getSessionCookieName(), "", 0);

/** Cookie name prefix for flash messages (keyed by per-request ID) */
const FLASH_COOKIE_PREFIX = "flash_";

/** Build the cookie name for a keyed flash message. */
const flashCookieName = (id: string): string => `${FLASH_COOKIE_PREFIX}${id}`;

/** Read a keyed flash cookie's raw value from parsed request cookies. */
export const readFlashCookie = (
  cookies: ReadonlyMap<string, string>,
  id: string,
): string | undefined => cookies.get(flashCookieName(id));

const FlashIdSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,32}$/));

/** Validate a `?flash=` query identifier before cookie lookup or clearing. */
export const parseFlashId = parserFor(FlashIdSchema);

/** Single-char cookie tag for each flash level. */
const FLASH_TYPE_CHAR = {
  error: "e",
  info: "i",
  success: "s",
  warning: "w",
} as const satisfies Record<FlashLevel, string>;

type FlashCookieTag = (typeof FLASH_TYPE_CHAR)[FlashLevel];

const FLASH_TAG_TO_LEVEL: Record<FlashCookieTag, FlashLevel> = {
  e: "error",
  i: "info",
  s: "success",
  w: "warning",
};

const OptionalNonEmptyTextSchema = v.optional(NonEmptyTextSchema);

const FlashCookieSchema = v.strictObject({
  f: OptionalNonEmptyTextSchema,
  m: v.string(),
  r: OptionalNonEmptyTextSchema,
  t: v.picklist(["e", "i", "s", "w"] as const),
});

/** Parsed flash cookie payload, carrying the stash token only at the boundary. */
export type ParsedFlashCookie = Flash & {
  formToken?: string | undefined;
};

/** Build a flash cookie containing a success, error, or info message, keyed by
 * ID. `level` defaults to success/error from `succeeded`. Pass it to override.
 * `formToken` redeems the in-memory form re-fill stash on the follow-up GET.
 * It rides in this HttpOnly, SameSite=Strict cookie instead of the URL so
 * nobody can guess it or leak it via history or referrer. */
export const buildFlashCookie = (
  id: string,
  message: string,
  succeeded: boolean,
  result?: string,
  level: FlashLevel = succeeded ? "success" : "error",
  formToken?: string,
): string => {
  const type = FLASH_TYPE_CHAR[level];
  // Keys are assigned in alphabetical order so the serialized JSON matches the
  // sorted object literals the tests build. Parsing is order-independent.
  const obj: Record<string, string> = {
    ...(formToken ? { f: formToken } : {}),
    m: message,
    ...(result ? { r: result } : {}),
    t: type,
  };
  const value = encodeURIComponent(JSON.stringify(obj));
  return formatCookie(flashCookieName(id), value, 10);
};

/** Clear a keyed flash cookie (set after reading) */
export const clearFlashCookie = (id: string): string =>
  formatCookie(flashCookieName(id), "", 0);

/** Parse a flash cookie value into message fields, optional result, and the
 * optional form re-fill stash token. Returns null for malformed input. */
export const parseFlashValue = (value: string): ParsedFlashCookie | null => {
  const decoded = decodeUriComponentOrNull(value);
  if (decoded === null) return null;
  const obj = parseOrNull(FlashCookieSchema, parseJsonOrNull(decoded));
  if (obj === null) return null;
  const level = FLASH_TAG_TO_LEVEL[obj.t];
  return {
    error: level === "error" ? obj.m : undefined,
    formToken: obj.f,
    info: level === "info" ? obj.m : undefined,
    result: obj.r,
    success: level === "success" ? obj.m : undefined,
    warning: level === "warning" ? obj.m : undefined,
  };
};
