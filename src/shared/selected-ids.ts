// effects: pure
import type { FormParams } from "#shared/forms/data.ts";
import { idSet } from "#shared/fp/records.ts";

/** From a form's number-array `field`, keep only the ids that belong to an
 * `allowed` option, so a crafted form cannot link an id that is not offered. */
export const selectedIdsFromForm = (
  form: FormParams,
  field: string,
  allowed: readonly { id: number }[],
): number[] => {
  const valid = idSet(allowed);
  return form.getNumberArray(field).filter((id) => valid.has(id));
};
