/**
 * Resolve modifiers for checkout and rebuild them from stored rows in webhooks.
 * Stored `calc_value` is a positive magnitude converted here to signed pricing.
 */

import { hmacHash } from "#crypto/hashing.ts";
import type { TxScope } from "#db/client.ts";
import { getVisits, hashEmail, hashPhone } from "#db/contact-preferences.ts";
import { combinePageParts, readPart } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { modifierUsedQuantities } from "#db/modifier-usage.ts";
import {
  bookingModifierRows,
  getActiveModifiers,
  getModifierGroupListingIdsByModifierId,
  modifierIdsByAnswerId,
  modifierListings,
} from "#db/modifiers.ts";
import { assignedQuestionsPart } from "#db/questions/queries.ts";
import { addToTotal, byId, requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { itemsSubtotal } from "#shared/booking-fee.ts";
import { formatCurrency, toMinorUnits } from "#shared/currency.ts";
import { matchKey } from "#shared/keys.ts";
import {
  scopeIsChildDeadEnd,
  scopeReachesPage,
} from "#shared/listing-parents-rules.ts";
import type { CheckoutItem, ModifierSpec } from "#shared/payments.ts";
import {
  type ModifierTrigger,
  signedModifierValue,
} from "#shared/price-modifier.ts";
import type { Modifier } from "#types";

/** Resolve listing ids covered by each group-scoped modifier. */
type GroupScopeResolver = (
  groupScopedIds: number[],
  tx?: TxScope,
) => Promise<Map<number, number[]>>;

const liveGroupScopeResolver: GroupScopeResolver =
  getModifierGroupListingIdsByModifierId;

/** Per-modifier in-scope listing ids: null means whole order. */
type ListingScopes = Map<number, number[] | null>;

const scopeOf = (scopes: ListingScopes, modifier: Modifier): number[] | null =>
  requiredMapValue(scopes, modifier.id);

/** Active opt-in add-on modifiers paired with their resolved listing scopes. */
export type OptionalAddOns = { optional: Modifier[]; scopes: ListingScopes };

/** Batched listing scopes for modifiers (null means whole order). */
const listingIdsByModifierId = async (
  modifiers: Modifier[],
  resolveGroupScopes: GroupScopeResolver = liveGroupScopeResolver,
  tx?: TxScope,
): Promise<ListingScopes> => {
  const listingScoped = modifiers.filter((m) => m.scope === "listings");
  const groupScoped = modifiers.filter((m) => m.scope === "groups");
  const allScoped = modifiers.filter((m) => m.scope === "all");
  // Sequential even without a transaction: a transaction runs one statement
  // at a time, so its two reads cannot overlap.
  const listingLinks = await modifierListings.getIdsByKeys(
    listingScoped.map((m) => m.id),
    tx,
  );
  const groupLinks = await resolveGroupScopes(
    groupScoped.map((m) => m.id),
    tx,
  );
  // Each lookup seeds an entry for every id it was given, so these maps cover
  // exactly the scoped modifiers — copy their links straight in.
  return new Map<number, number[] | null>([
    ...allScoped.map((m) => [m.id, null] as const),
    ...listingLinks,
    ...groupLinks,
  ]);
};

/** Build the checkout spec for a modifier applied `quantity` times. */
const toSpec = (
  modifier: Modifier,
  quantity: number,
  listingIds: number[] | null,
): ModifierSpec => ({
  id: modifier.id,
  kind: modifier.calcKind,
  listingIds,
  name: modifier.name,
  quantity,
  trigger: modifier.trigger,
  value: signedModifierValue(modifier),
});

/** Subtotal of items covered by a modifier scope (whole cart when null). */
const inScopeSubtotal = (
  items: CheckoutItem[],
  listingIds: number[] | null,
): number =>
  itemsSubtotal(
    listingIds === null
      ? items
      : items.filter((i) => listingIds.includes(i.listingId)),
  );

/** Eligible modifier candidate before stock clamping. */
type Candidate = {
  modifier: Modifier;
  listingIds: number[] | null;
  quantity: number;
};

/** Clamp requested modifier quantity to remaining stock (unlimited when null). */
const stockedQuantity = (
  modifier: Modifier,
  requested: number,
  used: Map<number, number>,
): number => {
  if (modifier.stock === null) return requested;
  const remaining = modifier.stock - (used.get(modifier.id) ?? 0);
  return Math.max(0, Math.min(requested, remaining));
};

/** Validate stored max_per_order when a modifier actually applies to a cart. */
const checkedPerOrderCap = (modifier: Modifier, cap: number): number => {
  if (!Number.isInteger(cap) || cap < 1) {
    throw new Error(
      `Modifier "${modifier.name}" (id ${modifier.id}) stores max_per_order ${cap}. The column must hold a whole number of 1 or more`,
    );
  }
  return cap;
};

/** Requested count for one modifier on a cart (below 1 means not triggered). */
const triggerQuantity = (
  modifier: Modifier,
  codeIndex: string | null,
  addOns: Map<number, number>,
  answerQuantities: Map<number, number>,
): number => {
  if (modifier.trigger === "code") {
    return codeIndex !== null && modifier.codeIndex === codeIndex ? 1 : 0;
  }
  if (modifier.trigger === "optional") return addOns.get(modifier.id) ?? 0;
  if (modifier.trigger === "answer") {
    const requested = answerQuantities.get(modifier.id) ?? 0;
    const cap = modifier.maxPerOrder;
    if (requested < 1 || cap === null) return requested;
    return Math.min(requested, checkedPerOrderCap(modifier, cap));
  }
  return 1;
};

const activeModifiersById = async (): Promise<Map<number, Modifier>> =>
  byId(await getActiveModifiers());

/** Resolve in-scope listing ids for active answer-triggered modifiers. */
const answerModifierScopes = async (ids: number[]): Promise<ListingScopes> => {
  const byId = await activeModifiersById();
  return listingIdsByModifierId(
    ids
      .map((id) => byId.get(id))
      .filter(
        (modifier): modifier is Modifier => modifier?.trigger === "answer",
      ),
  );
};

const scopeCoversListing = (
  scope: number[] | null | undefined,
  listingId: number,
): boolean =>
  scope === null || (Array.isArray(scope) && scope.includes(listingId));

/** Total requested quantity per answer-triggered modifier within its scope. */
export const answerModifierQuantities = async (
  listingAnswerIds: Record<string, number[]> | undefined,
  listingQuantities: Map<number, number>,
): Promise<Map<number, number>> => {
  const entries = Object.entries(listingAnswerIds ?? {});
  const answerIds = unique(entries.flatMap(([, ids]) => ids));
  const modifiersByAnswer = await modifierIdsByAnswerId(answerIds);
  if (modifiersByAnswer.size === 0) return new Map();
  const scopes = await answerModifierScopes(
    unique([...modifiersByAnswer.values()].flat()),
  );

  const quantities = new Map<number, number>();
  for (const [listingIdStr, ids] of entries) {
    const listingId = Number(listingIdStr);
    // Answers are filed under the order's own lines, so every key here has a
    // chosen quantity. A miss prices the modifier by NaN, so fail loudly.
    const count = requiredMapValue(listingQuantities, listingId);
    const modifierIds = ids.flatMap((id) => modifiersByAnswer.get(id) ?? []);
    for (const modifierId of modifierIds) {
      if (scopeCoversListing(scopes.get(modifierId), listingId)) {
        addToTotal(quantities, modifierId, count);
      }
    }
  }
  return quantities;
};

export type PricingContext = { visits: number };

const NO_VISITS: PricingContext = { visits: 0 };

export const buyerVisits = async (
  email?: string,
  phone?: string,
): Promise<number> => {
  const usable = (value: string | undefined): value is string =>
    typeof value === "string" && value.trim() !== "";
  const hashes = await Promise.all(
    [
      usable(email) ? hashEmail(email) : null,
      usable(phone) ? hashPhone(phone) : null,
    ].filter((hash): hash is Promise<string> => hash !== null),
  );
  if (hashes.length === 0) return 0;
  const counts = await Promise.all(hashes.map(getVisits));
  return Math.max(0, ...counts);
};

export type ResolveOptions = {
  code?: string;
  addOns?: Map<number, number>;
  answerQuantities?: Map<number, number>;
  ctx?: PricingContext;
};

/** Active modifiers eligible for a cart before stock clamping. */
const eligibleCandidates = async (
  items: CheckoutItem[],
  opts: ResolveOptions,
): Promise<Candidate[]> => {
  const addOns = opts.addOns ?? new Map<number, number>();
  const answerQuantities = opts.answerQuantities ?? new Map<number, number>();
  const ctx = opts.ctx ?? NO_VISITS;
  const codeIndex = opts.code?.trim()
    ? await hmacHash(matchKey(opts.code))
    : null;
  const activeModifiers = await getActiveModifiers();
  const scopes = await listingIdsByModifierId(activeModifiers);
  return (
    await Promise.all(
      activeModifiers.map(async (modifier): Promise<Candidate | null> => {
        if (modifier.minVisits > ctx.visits) return null;
        const listingIds = scopeOf(scopes, modifier);
        const base = inScopeSubtotal(items, listingIds);
        // A scoped modifier only applies alongside its listings/groups.
        if (listingIds !== null && base === 0) return null;
        if (base < modifier.minSubtotal) return null;
        // The quantity runs last: its corrupt-cap refusal must only fire for
        // a modifier the gates say this cart will really apply.
        const quantity = triggerQuantity(
          modifier,
          codeIndex,
          addOns,
          answerQuantities,
        );
        if (quantity < 1) return null;
        return { listingIds, modifier, quantity };
      }),
    )
  ).filter((c): c is Candidate => c !== null);
};

/** A read over a checkout cart: the items plus the resolve options. */
type CartRead<Out> = (
  items: CheckoutItem[],
  opts?: ResolveOptions,
) => Promise<Out>;

/** Shared eligibility and stock-usage loader for resolve and sold-out checks. */
const stockAwareCartRead =
  <Out>(
    keep: (candidate: Candidate) => boolean,
    project: (candidates: Candidate[], used: Map<number, number>) => Out,
  ): CartRead<Out> =>
  async (items, opts = {}) => {
    const candidates = (await eligibleCandidates(items, opts)).filter(keep);
    const used = await modifierUsedQuantities(
      candidates
        .filter((c) => c.modifier.stock !== null)
        .map((c) => c.modifier.id),
    );
    return project(candidates, used);
  };

/** Resolve modifiers for a cart, clamping quantities to remaining stock. */
export const resolveModifiers: CartRead<ModifierSpec[]> = stockAwareCartRead(
  () => true,
  (candidates, used) =>
    candidates
      .map((c) => ({
        candidate: c,
        quantity: stockedQuantity(c.modifier, c.quantity, used),
      }))
      .filter(({ quantity }) => quantity >= 1)
      .map(({ candidate, quantity }) =>
        toSpec(candidate.modifier, quantity, candidate.listingIds),
      ),
);

/** Names of stock-limited answer modifiers whose requested quantity exceeds stock. */
export const oversubscribedAnswerTiers: CartRead<string[]> = stockAwareCartRead(
  (c) => c.modifier.trigger === "answer" && c.modifier.stock !== null,
  (limited, used) =>
    limited
      .filter((c) => stockedQuantity(c.modifier, c.quantity, used) < c.quantity)
      .map((c) => c.modifier.name),
);

/** Display details for an opt-in add-on offered on the public order form. */
export type AddOnOption = {
  id: number;
  name: string;
  /** Buyer-facing price effect, for example "+£5", "−10%", "×1.5". */
  priceLabel: string;
  /** True when selecting this add-on can route an otherwise-free cart to payment. */
  requiresPayment: boolean;
  /** The most units a buyer can select, capped by remaining stock. */
  maxQuantity: number;
};

/** Default ceiling on the add-on quantity selector when stock is unlimited. */
export const ADDON_MAX_QUANTITY = 20;

/** The buyer-facing price label for an add-on: a signed amount or percentage,
 * or a bare multiplier (whose factor already encodes its direction). */
const addOnPriceLabel = (modifier: Modifier): string => {
  if (modifier.calcKind === "multiply") return `×${modifier.calcValue}`;
  const sign = modifier.direction === "discount" ? "−" : "+";
  const amount =
    modifier.calcKind === "fixed"
      ? formatCurrency(toMinorUnits(modifier.calcValue))
      : `${modifier.calcValue}%`;
  return `${sign}${amount}`;
};

const addOnCanRequirePayment = (modifier: Modifier): boolean =>
  modifier.calcKind === "fixed" && signedModifierValue(modifier) > 0;

/** Resolve the opt-in add-ons and their listing scopes from active modifiers. */
export const optionalAddOnsFromActive = async (
  active: Modifier[],
  resolveGroupScopes?: GroupScopeResolver,
  tx?: TxScope,
): Promise<OptionalAddOns> => {
  const optional = active.filter((m) => m.trigger === "optional");
  return {
    optional,
    scopes: await listingIdsByModifierId(optional, resolveGroupScopes, tx),
  };
};

/** Active opt-in add-ons and the listings that can offer them. */
export const optionalAddOnsWithScopes = async (
  resolveGroupScopes?: GroupScopeResolver,
  tx?: TxScope,
): Promise<OptionalAddOns> =>
  optionalAddOnsFromActive(
    await getActiveModifiers(tx),
    resolveGroupScopes,
    tx,
  );

const bookingAddOns = async (active: Modifier[], pageListingIds: number[]) => {
  const { optional, scopes } = await optionalAddOnsFromActive(active);
  const pageIds = new Set(pageListingIds);
  const scoped = optional.filter((modifier) =>
    scopeReachesPage(scopeOf(scopes, modifier), pageIds),
  );
  const used = await modifierUsedQuantities(
    scoped.filter((m) => m.stock !== null).map((m) => m.id),
  );
  return scoped
    .map((modifier) => ({
      maxQuantity: stockedQuantity(modifier, ADDON_MAX_QUANTITY, used),
      modifier,
    }))
    .filter(({ maxQuantity }) => maxQuantity >= 1)
    .map(({ maxQuantity, modifier }) => ({
      id: modifier.id,
      maxQuantity,
      name: modifier.name,
      priceLabel: addOnPriceLabel(modifier),
      requiresPayment: addOnCanRequirePayment(modifier),
    }));
};

/** Child questions belong on the form. Only the page listings decide add-ons. */
export const bookingFieldsPart = (
  pageListingIds: number[],
  questionListingIds: number[],
) =>
  combinePageParts(
    {
      active: bookingModifierRows(),
      questions: assignedQuestionsPart(questionListingIds),
    },
    async ({ active, questions }) => ({
      ...questions,
      addOns: await bookingAddOns(active, pageListingIds),
      promoCodesEnabled: active.some((m) => m.trigger === "code"),
    }),
  );

export const getBookingFields = (
  pageListingIds: number[],
  questionListingIds = pageListingIds,
) => readPart(bookingFieldsPart(pageListingIds, questionListingIds));

/** Shared reachability check for live and candidate add-on scopes. */
export const childOnlyAddOnNameWithScopes = (
  { optional, scopes }: OptionalAddOns,
  childId: number,
  parentPageListingIds: readonly number[],
): string | null => {
  const suppressed = new Set([childId]);
  const reachable = new Set(parentPageListingIds);
  const blocking = optional.find((modifier) =>
    scopeIsChildDeadEnd(scopeOf(scopes, modifier), suppressed, reachable),
  );
  return blocking?.name ?? null;
};

type ListingActivity = {
  id: number;
  active?: boolean;
};

export type ListingGroupMembership = ListingActivity & {
  groupIds: number[];
};

/** Build in-memory group membership view for one listing. */
export const toListingGroupMembership = (
  listing: { id: number; active: boolean },
  membership: Map<number, number[]>,
): ListingGroupMembership => ({
  active: listing.active,
  groupIds: listingGroups.idsFor(membership, listing.id),
  id: listing.id,
});

/** Listing ids belonging to any of `groupIds`. */
export const listingIdsInGroups = (
  groupIds: number[],
  allListings: ListingGroupMembership[],
): number[] => {
  const groups = new Set(groupIds);
  return allListings
    .filter((listing) => listing.groupIds.some((g) => groups.has(g)))
    .map((listing) => listing.id);
};

/** Post-save opt-in add-on shape for child-reachability validation. */
export type AddOnReachabilityCheck = {
  active: boolean;
  trigger: ModifierTrigger;
  name: string;
  scope: number[] | null;
};

/** Error message when an active opt-in add-on cannot be reached by any public page. */
export const childUnreachableAddOnError = (
  candidate: AddOnReachabilityCheck,
  childListingIds: Set<number>,
  reachablePageIds: Set<number>,
): string | null => {
  if (!candidate.active || candidate.trigger !== "optional") return null;
  return scopeIsChildDeadEnd(candidate.scope, childListingIds, reachablePageIds)
    ? t("modifiers.err_child_only_addon", { name: candidate.name })
    : null;
};

/** Active non-child listing ids that serve a public booking page. */
export const reachablePageIds = (
  listings: readonly ListingActivity[],
  suppressedChildIds: Set<number>,
): Set<number> =>
  new Set(
    listings
      .filter(
        (listing) => listing.active && !suppressedChildIds.has(listing.id),
      )
      .map((listing) => listing.id),
  );
