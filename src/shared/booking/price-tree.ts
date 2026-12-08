// effects: pure
import { childDaysFromParent, childSupportsDays } from "#booking/model.ts";
import {
  type BookingNode,
  type BookingTree,
  nodeFixedQuantity,
  type PriceRule,
} from "#booking/tree.ts";
import { requireValue } from "#shared/required-value.ts";
import { type DayPricedListing, dayPriceFor } from "#types";

/** The discriminant of {@link PriceRule} — the set of price tiers. Their
 * precedence is NOT this type's business (a union has no order). Precedence
 * lives in {@link PRICE_RULE_PRECEDENCE}. Deriving the type from the union
 * keeps the tier list in one place. A new tier on {@link PriceRule} causes a
 * compile error in every keyed table below. */
export type PriceRuleKind = PriceRule["kind"];

/**
 * The unified **unit price** derivation — one evaluation of a node's `priceRule`
 * that replaces the old `itemUnitPrice` + `applyPackageOverrides` pair.
 * `priceCheckout` still layers the non-line
 * components (modifiers, reservation deposit, booking fee, the `/pay` balance)
 * over these line prices — this module only decides the per-ticket line price.
 */

/** `DAY_PRICE` is NEVER base × days. It is the package member's per-day
 * override for the chosen count when one is set, else the listing's own entered
 * day price.
 *
 * An explicit free `0` counts everywhere, so a zero price is honoured rather
 * than treated as absent.
 *
 * `customPrices` carries two different things: the buyer's pay-more input, and
 * a signed QR-token override for a fixed-price `BASE` listing. A listing is
 * never both `customisable_days` and `can_pay_more`, which `listings-actions.ts`
 * enforces at save. */
/** The listing facts {@link effectivePrice} prices from. This structural
 * subset of `ListingWithCount` lets narrow webhook and email listing rows use
 * the same checkout evaluation. */
export type PricedListing = DayPricedListing & {
  id: number;
  unitPrice: number;
};

/** The shared "no buyer custom prices" map for callers pricing configured
 * amounts only (webhooks, revalidation, bundle totals). */
export const NO_CUSTOM_PRICES: ReadonlyMap<number, number> = new Map();

// ---------------------------------------------------------------------------
// Price rules as data — one table keyed by kind decides *which* tier a listing
// gets (precedence order) and *how* each tier prices (evaluation).
// ---------------------------------------------------------------------------

/** The listing facts that decide WHICH price rule a listing gets, checked in
 * precedence order. `payMore` is present only for pay-what-you-want listings.
 * Surfaces outside the tree builder (webhook payloads, payment revalidation)
 * use a narrower listing shape with no pay-more fields. They omit `payMore`
 * and never select `PAY_MORE`. */
export type PriceRuleInputs = {
  /** A flat package override (including an explicit free `0`). Absent for a
   * non-member line. */
  readonly overrideMinor: number | undefined;
  /** A customisable member's per-day overrides (day count → per-unit minor). */
  readonly dayOverrides: ReadonlyMap<number, number> | undefined;
  /** Whether the listing prices per booked day count. */
  readonly customisableDays: boolean;
  /** Whether the listing is pay-what-you-want (`can_pay_more`). */
  readonly payMore?: boolean | undefined;
};

/** What an evaluated price rule reads to resolve its per-ticket price. */
type PriceEvalContext = {
  readonly listing: PricedListing;
  readonly customPrices: ReadonlyMap<number, number>;
  readonly dayCount: number;
};

/** The buyer's submitted price for this listing, else its fixed unit price. A
 * genuine `0` (a free pay-more booking, or a `0` QR override) is honoured — the
 * map holds `0`, and `0` is not nullish, so `??` keeps it. */
const submittedOrUnitPrice = (ctx: PriceEvalContext): number =>
  ctx.customPrices.get(ctx.listing.id) ?? ctx.listing.unitPrice;

type PriceRuleSpec<K extends PriceRuleKind> = {
  readonly appliesTo: (inputs: PriceRuleInputs) => boolean;
  readonly build: (inputs: PriceRuleInputs) => Extract<PriceRule, { kind: K }>;
  readonly evaluate: (
    rule: Extract<PriceRule, { kind: K }>,
    ctx: PriceEvalContext,
  ) => number;
};

/** Every price tier as data, keyed by {@link PriceRuleKind}. Because this
 * map is exhaustive, a new {@link PriceRule} tier causes a compile error
 * until defined. Neither the selector nor the evaluator can silently fall
 * through. Adding a tier (such as "early bird") takes one entry here and one
 * in {@link PRICE_RULE_PRECEDENCE}, with nothing else to edit. */
const PRICE_RULES: { [K in PriceRuleKind]: PriceRuleSpec<K> } = {
  BASE: {
    // The terminal fallback: always applies, so selection is total.
    appliesTo: () => true,
    build: () => ({ kind: "BASE" }),
    // A fixed listing, optionally carrying a signed QR-token override.
    evaluate: (_rule, ctx) => submittedOrUnitPrice(ctx),
  },
  DAY_PRICE: {
    appliesTo: (inputs) => inputs.customisableDays,
    build: (inputs) => ({ kind: "DAY_PRICE", overrides: inputs.dayOverrides }),
    // A customisable member's per-day override for the chosen count, else the
    // listing's own entered day price — NEVER base × days. Uses 0 for an unoffered count.
    evaluate: (rule, ctx) =>
      rule.overrides?.get(ctx.dayCount) ??
      dayPriceFor(ctx.listing, ctx.dayCount) ??
      0,
  },
  OVERRIDE: {
    appliesTo: (inputs) => inputs.overrideMinor !== undefined,
    // `appliesTo` guarantees the override is set.
    build: (inputs) => ({
      amountMinor: requireValue(
        inputs.overrideMinor,
        "OVERRIDE rule requires overrideMinor",
      ),
      kind: "OVERRIDE",
    }),
    // The flat package price, including an explicit free `0`.
    evaluate: (rule) => rule.amountMinor,
  },
  PAY_MORE: {
    appliesTo: (inputs) => inputs.payMore === true,
    build: () => ({ kind: "PAY_MORE" }),
    // The buyer's pay-what-you-want input (falls back to the minimum unit price).
    evaluate: (_rule, ctx) => submittedOrUnitPrice(ctx),
  },
};

/** Compile-time assertion that `order` names EVERY {@link PriceRuleKind}. A
 * new {@link PriceRule} tier causes a type error here until it gets a place
 * in precedence, so it can never fall through to `BASE`. `T` is inferred as a
 * literal tuple (`const`), and the conditional collapses to `never` when a
 * kind is missing. */
const orderedKinds = <const T extends readonly PriceRuleKind[]>(
  order: [PriceRuleKind] extends [T[number]] ? T : never,
): T => order;

/** The price-rule precedence as data, highest first: the FIRST kind whose
 * {@link PriceRuleSpec.appliesTo} accepts the listing wins — `OVERRIDE >
 * PAY_MORE > DAY_PRICE > BASE`. This is the single source of truth for rule
 * precedence. `BASE` always applies and sits last, so a match is always
 * found. The list is exhaustive ({@link orderedKinds}), so it stays in step
 * with {@link PRICE_RULES}. */
const PRICE_RULE_PRECEDENCE = orderedKinds([
  "OVERRIDE",
  "PAY_MORE",
  "DAY_PRICE",
  "BASE",
]);

/** Choose a listing's {@link PriceRule} by the {@link PRICE_RULE_PRECEDENCE}
 * order — the ONE selector the tree builder and every member-pricing surface
 * share, so the precedence can never fork per surface. */
export const selectPriceRule = (inputs: PriceRuleInputs): PriceRule => {
  // `BASE` always applies and is last, so a matching kind is always found.
  const kind = requireValue(
    PRICE_RULE_PRECEDENCE.find((k) => PRICE_RULES[k].appliesTo(inputs)),
    "selectPriceRule: no matching price rule",
  );
  return PRICE_RULES[kind].build(inputs);
};

/** Build a package member's {@link PriceRule} from its package pricing.
 * Precedence is flat override (including free `0`) > per-day overrides >
 * listing day or base price. Webhook and revalidation surfaces use this
 * narrower wrapper around {@link selectPriceRule}, which omits `payMore`. A
 * package member is never pay-what-you-want, so it only yields
 * `OVERRIDE > DAY_PRICE > BASE`. Pass `flatOverrideMinor` undefined for a
 * non-member line to use listing pricing. */
export const packageMemberPriceRule = (
  flatOverrideMinor: number | undefined,
  dayOverrides: ReadonlyMap<number, number> | undefined,
  customisableDays: boolean,
): PriceRule =>
  selectPriceRule({
    customisableDays,
    dayOverrides,
    overrideMinor: flatOverrideMinor,
  });

export const effectivePrice = (
  priceRule: PriceRule,
  listing: PricedListing,
  customPrices: ReadonlyMap<number, number>,
  dayCount: number,
): number => {
  // Dispatch to this rule's evaluator. The cast bridges TS's inability to
  // correlate `priceRule.kind` with its narrowed spec. The map is exhaustive,
  // so every kind has one.
  const { evaluate } = PRICE_RULES[
    priceRule.kind
  ] as PriceRuleSpec<PriceRuleKind>;
  return evaluate(priceRule, { customPrices, dayCount, listing });
};

/** The minimum unavoidable child charge for ONE unit of a parent member. The
 * fold requires chosen children to total the parent quantity (a sole bookable
 * child is auto-selected). Each booked parent unit therefore carries at least
 * its cheapest bookable child's price. `bookableChildIds` limits the minimum
 * to children a buyer can choose, a render fact absent from the tree.
 * `childSupportsDays` drops children that cannot serve this span, so an
 * unoffered day count must not price as free. Returns 0 for childless members
 * or parents with no bookable child, which the bookable gate rejects earlier. */
const minBookableChildPrice = (
  node: BookingNode,
  days: number,
  bookableChildIds: ReadonlySet<number>,
): number => {
  const prices = node.children
    .filter((child) => bookableChildIds.has(child.listingId))
    .filter((child) => childSupportsDays(child, days))
    .map((child) =>
      effectivePrice(child.priceRule, child.listing, NO_CUSTOM_PRICES, days),
    );
  return prices.length === 0 ? 0 : Math.min(...prices);
};

const packageMemberDays = (
  node: BookingNode,
  chosenDays: number | undefined,
): number => {
  const fixedDays = childDaysFromParent<number | null>(node.listing, null, 1);
  return fixedDays === null
    ? requireValue(
        chosenDays,
        "packageMemberDays: customisable member requires chosenDays",
      )
    : fixedDays;
};

/** The bundle total for one package. Fixed members use their own spans.
 * Customisable members use `chosenDays`. */
export const packageBundleTotal = (
  tree: BookingTree,
  chosenDays: number | undefined,
  bookableChildIds: ReadonlySet<number>,
): number =>
  tree.nodes.reduce((sum, node) => {
    const days = packageMemberDays(node, chosenDays);
    return (
      sum +
      (effectivePrice(node.priceRule, node.listing, NO_CUSTOM_PRICES, days) +
        minBookableChildPrice(node, days, bookableChildIds)) *
        nodeFixedQuantity(node)
    );
  }, 0);
