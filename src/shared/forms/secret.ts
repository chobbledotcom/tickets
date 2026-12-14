// effects: pure
/**
 * Masked secret form fields: distinguish an unchanged mask sentinel from an
 * explicit clear or a newly supplied value.
 */

import { isMaskSentinel } from "#db/settings/mask.ts";
import type { FormParams } from "#shared/form-data.ts";

/**
 * Result of processing a secret form field.
 * - "unchanged": sentinel detected -> keep existing value
 * - "cleared": empty value submitted -> caller decides
 * - "provided": new non-empty value submitted -> update
 */
export type SecretFieldResult =
  | { action: "unchanged" }
  | { action: "cleared" }
  | { action: "provided"; value: string };

/** Classify a trimmed submitted secret value. */
export const classifySecretValue = (raw: string): SecretFieldResult => {
  if (isMaskSentinel(raw)) return { action: "unchanged" };
  if (!raw) return { action: "cleared" };
  return { action: "provided", value: raw };
};

/** Extract and classify a secret field from a form submission. */
export const processSecretField = (
  form: FormParams,
  fieldName: string,
): SecretFieldResult => classifySecretValue(form.getString(fieldName));
