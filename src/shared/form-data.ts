// effects: pure
/**
 * Utilities for reading values from form data (URLSearchParams).
 */

import type { Result } from "#shared/result.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";

/**
 * URLSearchParams extended with form-specific helpers.
 */
export class FormParams extends URLSearchParams {
  getString(key: string): string {
    return this.get(key)?.trim() ?? "";
  }

  /** Read one field exactly as submitted — no trimming. Throws when the
   * field never arrived: this is for fields our own form always posts, so
   * absence means a hand-built request, not an empty message. */
  getRaw(key: string): string {
    const value = this.get(key);
    if (value === null) {
      throw new Error(`Form field missing: ${key}`);
    }
    return value;
  }

  /** A checkbox/flag field: true only when the value is exactly "1" (how the
   * `getString(key) === "1"` at every call site. */
  getFlag(key: string): boolean {
    return this.getString(key) === "1";
  }

  /** Single field parsed as a non-negative integer, or null when blank/invalid. */
  getOptionalInt(key: string): number | null {
    return parseNonNegativeInt(this.getString(key));
  }

  /** Repeated values parsed as positive decimal ids, dropping invalid values. */
  getNumberArray(key: string): number[] {
    return this.getAll(key)
      .map(parsePositiveInt)
      .filter((n) => n !== null);
  }

  /** Validate a repeated field and return selected values in declared order. */
  getRepeatedPicklist<T extends string>(
    key: string,
    allowed: readonly T[],
  ): Result<T[], string> {
    const supplied = this.getAll(key);
    const invalid = supplied.find(
      (value) => !allowed.some((option) => option === value),
    );
    if (invalid !== undefined) return { error: invalid, ok: false };
    const selected = new Set(supplied);
    return { ok: true, value: allowed.filter((value) => selected.has(value)) };
  }

  /** Values for re-rendering a rejected form. Repeated controls use the comma
   * format consumed by checkbox-group fields instead of losing all but one. */
  toRenderValues(): Record<string, string> {
    return Object.fromEntries(
      [...new Set(this.keys())].map((key) => [key, this.getAll(key).join(",")]),
    );
  }
}

/** The rejected state of a form: the message, and the values the person
 *  submitted. Both are absent on a first view. */
export interface SubmittedValueProps {
  error?: string;
  values?: Record<string, string>;
}
