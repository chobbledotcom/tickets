// effects: pure
/** Read the link checkboxes one form submitted. A value that names no known
 *  kind or no whole id is dropped, as the image editor already did. */

import type { FormParams } from "#shared/form-data.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  type ItemLinkTarget,
  isItemLinkType,
  itemLinkTargets,
} from "./target.ts";

/** The links a form submitted under one checkbox name. */
export const parseItemLinkTargets = (
  form: FormParams,
  field: string,
): ItemLinkTarget[] =>
  form
    .getAll(field)
    .map((raw) => {
      const [itemType = "", itemId = ""] = raw.split(":");
      const id = parsePositiveInt(itemId);
      return isItemLinkType(itemType) && id !== null
        ? itemLinkTargets.of(itemType)(id)
        : null;
    })
    .filter((target): target is ItemLinkTarget => target !== null);
