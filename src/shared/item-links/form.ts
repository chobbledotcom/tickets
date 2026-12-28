// effects: pure
/** Read the link checkboxes one form submitted. Any value that names no known
 *  kind or no whole positive id is refused. */

import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  type ItemLinkTarget,
  isItemLinkType,
  itemLinkTargets,
} from "./target.ts";

/** The links a form submitted under one checkbox name, or an error message. */
export const parseItemLinkTargets = (
  form: FormParams,
  field: string,
): Result<ItemLinkTarget[]> => {
  const rawValues = form.getAll(field);
  const targets = rawValues.map((raw) => {
    const parts = raw.split(":");
    const [itemType = "", itemId = ""] = parts;
    const id = parts.length === 2 ? parsePositiveInt(itemId) : null;
    return isItemLinkType(itemType) && id !== null
      ? itemLinkTargets.of(itemType)(id)
      : null;
  });
  return targets.some((target) => target === null)
    ? errorResult("Invalid item link target")
    : okResult(
        targets.filter((target): target is ItemLinkTarget => target !== null),
      );
};
