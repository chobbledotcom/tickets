// effects: pure
import type { FormParams } from "#shared/forms/data.ts";
import { integerAtLeast, parseSignedInt } from "#shared/validation/number.ts";

export const REVISION_FIELD = "revision";

export const RevisionSchema = integerAtLeast(
  1,
  "revision must be a positive whole number",
);

/** A form without a whole number cannot match a stored revision. */
export const formRevisionOrNull = (form: FormParams): number | null =>
  parseSignedInt(form.getString(REVISION_FIELD));

export const revisionIsStale = (
  stored: { readonly revision: number },
  expected: number | null,
): boolean => stored.revision !== expected;
