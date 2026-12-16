// effects: pure
/**
 * Structured per-parent child choices read by the booking fold and the
 * option-demand judge. The HTML form parses `childQty<parent>_<child>` and
 * `childPrice<parent>_<child>` fields into this shape once at its boundary.
 * The JSON API builds it directly from its validated body instead of writing
 * synthetic form fields.
 */

import type { FormParams } from "#shared/form-data.ts";
import { splitPrefixedPair } from "#shared/split.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";

/** One child's chosen quantity and optional pay-more price string (major units)
 *  under one parent. */
export type ChildChoice = {
  readonly priceRaw?: string | undefined;
  readonly quantity: number;
};

/** Submitted child selections per parent listing id, keyed by child listing id. */
export type ChildChoices = ReadonlyMap<
  number,
  ReadonlyMap<number, ChildChoice>
>;

/** No child choices submitted. */
export const EMPTY_CHILD_CHOICES: ChildChoices = new Map();

const CHILD_QTY_PREFIX = "childQty";
const CHILD_PRICE_PREFIX = "childPrice";

type RawChildEntry =
  | { kind: "price"; parentId: number; childId: number; priceRaw: string }
  | { kind: "qty"; parentId: number; childId: number; quantity: number };

/** Parse `<prefix><parentId>_<childId>` into `[parentId, childId]`, or null. */
const parseChildFieldKey = (
  key: string,
  prefix: string,
): readonly [parentId: number, childId: number] | null => {
  const parts = splitPrefixedPair(key, prefix, "_");
  if (parts === null) return null;
  const parentId = parseNonNegativeInt(parts[0]);
  const childId = parseNonNegativeInt(parts[1]);
  return parentId !== null && childId !== null ? [parentId, childId] : null;
};

/** Parse one child quantity or price field from a submitted form, or null. */
const parseChildEntry = (
  form: FormParams,
  key: string,
): RawChildEntry | null => {
  const qtyIds = parseChildFieldKey(key, CHILD_QTY_PREFIX);
  if (qtyIds !== null) {
    const quantity = parseNonNegativeInt(form.getString(key));
    return quantity !== null && quantity > 0
      ? { childId: qtyIds[1], kind: "qty", parentId: qtyIds[0], quantity }
      : null;
  }
  const priceIds = parseChildFieldKey(key, CHILD_PRICE_PREFIX);
  if (priceIds !== null) {
    return {
      childId: priceIds[1],
      kind: "price",
      parentId: priceIds[0],
      priceRaw: form.getString(key),
    };
  }
  return null;
};

/** Combine the quantity and price entries that belong to one `(parent, child)`. */
const mergeChildEntries = (entries: readonly RawChildEntry[]): ChildChoice => {
  const qty = entries.find((entry) => entry.kind === "qty");
  const price = entries.find((entry) => entry.kind === "price");
  return {
    ...(price === undefined ? {} : { priceRaw: price.priceRaw }),
    quantity: qty === undefined ? 0 : qty.quantity,
  };
};

/** Group entries by key and fold each bucket into its map value. */
const groupMap = <T, K, V>(
  items: readonly T[],
  keyOf: (item: T) => K,
  buildValue: (group: readonly T[]) => V,
): Map<K, V> =>
  new Map(
    [...Map.groupBy(items, (item) => keyOf(item))].map(([key, group]) => [
      key,
      buildValue(group),
    ]),
  );

/** Parse every `childQty*` and `childPrice*` field from a submitted form. */
export const childChoicesFromForm = (form: FormParams): ChildChoices => {
  const entries = [...new Set(form.keys())].flatMap((key) => {
    const entry = parseChildEntry(form, key);
    return entry === null ? [] : [entry];
  });
  return groupMap(
    entries,
    (entry) => entry.parentId,
    (parentEntries) =>
      groupMap(parentEntries, (entry) => entry.childId, mergeChildEntries),
  );
};
