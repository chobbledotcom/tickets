// effects: pure
/** Read the link checkboxes one form submitted. Any value that names no known
 *  kind or no whole positive id is refused. */

import { t } from "#i18n";
import type { FormParams } from "#shared/forms/data.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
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
): Result<ItemLinkTarget[]> =>
  parseEach((raw: string): Result<ItemLinkTarget> => {
    const parts = raw.split(":");
    const [itemType = "", itemId = ""] = parts;
    const id = parts.length === 2 ? parsePositiveInt(itemId) : null;
    return isItemLinkType(itemType) && id !== null
      ? okResult(itemLinkTargets.of(itemType)(id))
      : errorResult(t("error.invalid_item_link"));
  })(form.getAll(field));
