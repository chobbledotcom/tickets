// effects: pure
/**
 * One wire format, so the public `/order` gallery and the admin availability
 * checker speak the same language:
 *
 *   select_<listingId>=1          a chosen listing
 *   select_package_<groupId>=1    a chosen package
 *   start_date                    the anchor date the selection was made for
 *   order                         option keys, comma-separated, in add order
 *
 * `order` exists so availability messages can honour the earlier choice.
 */

import { listingNodeKey } from "#booking/tree.ts";
import { packageOptionKey } from "#shared/order/options.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

export const SELECT_PREFIX = "select_";
export const PACKAGE_SELECT_PREFIX = "select_package_";
export const START_DATE_FIELD = "start_date";
/** The start date box of a POST form. The GET query keeps `START_DATE_FIELD`. */
export const START_DATE_BOX = "startDate";
/** Shared day count (range length) for every daily listing. */
export const DAY_COUNT_FIELD = "dayCount";
export const ORDER_FIELD = "order";

/** Extract ids from `prefix<id>=1` params, de-duplicated and ascending.
 * Values other than "1" and non-positive-integer ids are ignored, so a
 * hand-crafted query cannot smuggle in junk. */
const parseSelectedIds = (
  params: URLSearchParams,
  prefix: string,
  exclude?: string,
): number[] => {
  const ids = new Set<number>();
  for (const [key, value] of params) {
    if (!key.startsWith(prefix) || value !== "1") continue;
    if (exclude !== undefined && key.startsWith(exclude)) continue;
    const id = parsePositiveInt(key.slice(prefix.length));
    if (id !== null) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
};

/** Selected listing ids from `select_<id>=1` params (package selections use
 * their own prefix and never parse as listing ids). */
export const parseSelectedListingIds = (params: URLSearchParams): number[] =>
  parseSelectedIds(params, SELECT_PREFIX, PACKAGE_SELECT_PREFIX);

/** Selected package group ids from `select_package_<groupId>=1` params. */
export const parseSelectedPackageIds = (params: URLSearchParams): number[] =>
  parseSelectedIds(params, PACKAGE_SELECT_PREFIX);

export const selectedListingQuantities = (
  params: URLSearchParams,
): Map<number, number> =>
  new Map(parseSelectedListingIds(params).map((id) => [id, 1]));

export const selectedStartDate = (params: URLSearchParams): string => {
  const start = params.get(START_DATE_FIELD) ?? "";
  return isIsoDate(start) ? start : "";
};

/**
 * Return the selection as ordered option keys ("listing:5", "package:3").
 * The client-maintained `order` field sets the sequence for selected keys it
 * names. Selected keys omitted from `order` are appended in id order, so
 * visitors without JavaScript still get a deterministic order. A tampered
 * `order` value cannot add or keep an unselected key.
 */
export const orderedSelectionKeys = (params: URLSearchParams): string[] => {
  const selected = new Set([
    ...parseSelectedListingIds(params).map(listingNodeKey),
    ...parseSelectedPackageIds(params).map(packageOptionKey),
  ]);
  const ordered: string[] = [];
  for (const key of (params.get(ORDER_FIELD) ?? "").split(",")) {
    if (selected.has(key)) {
      ordered.push(key);
      selected.delete(key);
    }
  }
  return [...ordered, ...selected];
};
