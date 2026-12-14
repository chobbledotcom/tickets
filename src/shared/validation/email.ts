// effects: pure
import * as v from "valibot";
import { parseOrNull } from "#shared/validation/parse.ts";

/**
 * Email validation: the single source of truth for valid email addresses
 * across the app. Also exports the branded ValidEmail type and its helpers.
 * Format checks delegate to valibot's `email` action. Other value-type
 * validators (phone, slug) can follow the same shape (schema, ValidXxx,
 * parseXxx, isValidXxx) with valibot.
 */

/**
 * A validated and normalized email address (trimmed, lowercased, with a
 * non-empty host containing at least one dot).
 *
 * The brand lets host-extraction code require this type instead of a bare
 * string. The compiler guarantees a host is present, so callers need no
 * missing-host fallback. Values come only from `parseEmail`, which runs
 * validation.
 */
export type ValidEmail = string & v.Brand<"ValidEmail">;

/**
 * Canonical email schema used across the app: `local@host.tld`. valibot's
 * `email` action guarantees a non-empty local part and a host containing at
 * least one dot. The input is trimmed and lowercased before validation, and the
 * output is branded as ValidEmail so a value can only be produced by passing
 * validation. All email validation that needs a normalized, carry-onward value
 * goes through this (see isValidEmail / parseEmail).
 */
export const EmailSchema: v.GenericSchema<string, ValidEmail> = v.pipe(
  v.string(),
  v.trim(),
  v.toLowerCase(),
  v.email(),
  v.brand("ValidEmail"),
);

/**
 * Format-only email schema: validates an address exactly as typed, without
 * trimming or lowercasing. Used by field validators that check raw user input
 * (see validateEmail in #templates/fields.ts).
 */
export const EmailFormatSchema = v.pipe(v.string(), v.email());

/** Whether a string is a valid email (trimmed) per EmailSchema. */
export function isValidEmail(email: string): boolean {
  return v.safeParse(EmailSchema, email).success;
}

/**
 * Parse and normalize a candidate email, returning the branded ValidEmail when
 * it is valid or null otherwise. Use this in preference to isValidEmail when the
 * validated address needs to be carried onward in a type-safe way.
 */
export function parseEmail(email: string): ValidEmail | null {
  return parseOrNull(EmailSchema, email);
}

/**
 * Host (everything after the last `@`) of a validated address. The ValidEmail
 * type guarantees a host is present, so there is no empty-host case to handle
 * and the compiler forbids passing a raw, unvalidated string.
 */
export function emailHost(email: ValidEmail): string {
  return email.slice(email.lastIndexOf("@") + 1);
}

/** Local part (everything before the last `@`) of a validated address. */
export function emailLocalPart(email: ValidEmail): string {
  return email.slice(0, email.lastIndexOf("@"));
}
