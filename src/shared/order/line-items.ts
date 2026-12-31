// effects: pure
/** The buyer-facing lines of one order: a package stays whole and concealed. */

import type { OrderLine } from "#db/attendees/balance.ts";
import { sumOf } from "#fp";
import type { LineItem } from "#shared/line-item.ts";
import { groupPackageRows } from "#shared/packages/rows.ts";
import { requireValue } from "#shared/required-value.ts";

/** Each group has one public name, even if it covers several listings. */
export const orderLineItems = (
  lines: readonly OrderLine[],
  fallbackName: string,
): LineItem[] =>
  groupPackageRows(
    lines,
    (line) => line.packageGroupId,
    (groupId) => groupId !== 0,
  ).map(({ rows }) => ({
    name: requireValue(rows[0], "Empty order group").name ?? fallbackName,
    quantity: sumOf((row: OrderLine) => row.quantity)(rows),
  }));
