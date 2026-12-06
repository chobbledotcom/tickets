// effects: pure
/**
 * Shared table header cell helper for admin collection tables.
 */

import { t } from "#i18n";
import { colClass } from "#templates/components/table-columns.ts";

/** A right-aligned quantity/count column header (`col-quantity`), labelled by a
 *  message key. Shared by the admin collection tables (attributes, questions,
 *  attendees) whose narrow numeric columns all use this same cell. */
export const quantityHeader = (labelKey: string): JSX.Element => (
  <th class={colClass("quantity")}>{t(labelKey)}</th>
);
