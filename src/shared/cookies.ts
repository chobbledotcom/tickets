// effects: pure
import * as v from "valibot";
import { isSecureMode } from "#shared/config.ts";
import type { Flash } from "#shared/flash-context.ts";
import { SESSION_MAX_AGE_S } from "#shared/limits.ts";
import { parseJson } from "#shared/validation/parse.ts";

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

/** Build the cookie name for a keyed flash message */
const flashCookieName = (id: string): string => `${FLASH_COOKIE_PREFIX}${id}`;

/** Visual level of a flash message: a positive result, a failure, or a
 * neutral acknowledgement. */
export type FlashLevel = "success" | "error" | "info";

/** Single-char cookie tag for each flash level. */
const FLASH_TYPE_CHAR: Record<FlashLevel, string> = {
  error: "e",
  info: "i",
  success: "s",
};

const FlashCookieSchema = v.object({
  m: v.string(),
  r: v.optional(v.string()),
  t: v.picklist(["e", "i", "s"]),
});

/** Build a flash cookie containing a success, error, or info message, keyed by
 * ID. `level` defaults to success/error from `succeeded`. */
export const buildFlashCookie = (
  id: string,
  message: string,
  succeeded: boolean,
  result?: string,
  level: FlashLevel = succeeded ? "success" : "error",
): string => {
  const type = FLASH_TYPE_CHAR[level];
  // Keys are assigned in alphabetical order so the serialized JSON matches the
  // sorted object literals the tests build. Parsing is order-independent.
  const obj: Record<string, string> = {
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

/** Read the message and optional result. */
export const parseFlashValue = (value: string): Flash => {
  const obj = parseJson(FlashCookieSchema, decodeURIComponent(value));
  return {
    error: obj.t === "e" ? obj.m : undefined,
    info: obj.t === "i" ? obj.m : undefined,
    result: obj.r,
    success: obj.t === "s" ? obj.m : undefined,
  };
};
