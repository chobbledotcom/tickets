// effects: pure
/**
 * The booking form only offers the dates and lengths EVERY item supports.
 * Two items with no overlap leave the buyer a bare "nothing is available"
 * with no way to tell which items clash. These rules name them.
 *
 * Pure and render-time only. When no rule speaks, the selectors keep their
 * plain "nothing available" copy.
 */

import { intersect } from "@std/collections/intersect";
import { t } from "#i18n";
import { nameList } from "#shared/name-list.ts";
import { allReasons, type Reason } from "#shared/reasons.ts";

/** Any cart item that can be named in a conflict message. */
type NamedCartItem = { name: string };

/** One page item and the start dates it can offer on its own. The id lets the
 * render path drop items whose names must stay hidden (concealed package
 * members) before any message names them. */
export type CartDateItem = NamedCartItem & {
  id: number;
  dates: readonly string[];
};

/** One page item and the booking lengths it supports on its own. */
export type CartLengthItem = NamedCartItem & {
  dayCounts: readonly number[];
};

/** What the conflict rules read: each item's own dates and booking lengths,
 * before the page narrows them to what all items share. */
export type CartFacts = {
  dateItems: readonly CartDateItem[];
  lengthItems: readonly CartLengthItem[];
};

/** Each name quoted for a sentence: 'Hall', 'Boat' and 'Marquee'. */
const quotedNames = (items: readonly NamedCartItem[]): string =>
  nameList(items.map((item) => `'${item.name}'`));

/** True when several items each offer something but nothing suits them all. */
const nothingShared = <T>(offers: readonly (readonly T[])[]): boolean =>
  offers.length >= 2 &&
  offers.every((offer) => offer.length > 0) &&
  intersect(...offers).length === 0;

/** A "nothing shared" rule: every item offers choices of its own, but no
 * single choice works for all of them. */
const nothingSharedRule =
  <Item extends NamedCartItem, Offer>(
    itemsOf: (facts: CartFacts) => readonly Item[],
    offersOf: (item: Item) => readonly Offer[],
    message: (names: string) => string,
  ): Reason<[CartFacts]> =>
  (facts) => {
    const items = itemsOf(facts);
    return nothingShared(items.map(offersOf))
      ? message(quotedNames(items))
      : null;
  };

/** The conflict rules, in display order. Each speaks only when it can name the
 * clash. Anything else falls back to the selectors' plain empty copy. */
const CART_CONFLICT_REASONS: readonly Reason<[CartFacts]>[] = [
  // An item with no dates of its own: the problem is that item, not the mix.
  // Speaks only when SOME items still have dates. When every item is
  // dateless, there are no "others" left to book. A single-item page has
  // nothing to book the others without. The selector's plain "no dates" copy
  // covers those cases instead.
  ({ dateItems }) => {
    const dateless = dateItems.filter((item) => item.dates.length === 0);
    return dateless.length > 0 && dateless.length < dateItems.length
      ? t("public.ticket.cart_item_no_dates", {
          count: dateless.length,
          names: quotedNames(dateless),
        })
      : null;
  },
  // Every item has dates, but no single date works for all of them.
  nothingSharedRule(
    (facts) => facts.dateItems,
    (item) => item.dates,
    (names) => t("public.ticket.cart_no_shared_date", { names }),
  ),
  // Every customisable item has lengths, but no length works for all of them.
  nothingSharedRule(
    (facts) => facts.lengthItems,
    (item) => item.dayCounts,
    (names) => t("public.ticket.cart_no_shared_length", { names }),
  ),
];

/** Every conflict stopping these items being booked together, in display
 * order — empty when the items get along (or the page sells one thing). */
export const cartConflictMessages = (facts: CartFacts): string[] =>
  allReasons(CART_CONFLICT_REASONS)(facts);
