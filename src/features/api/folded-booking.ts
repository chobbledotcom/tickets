import { buildBookingTree } from "#booking/build-tree.ts";
import type { ChildChoice, ChildChoices } from "#booking/child-choices.ts";
import type { FoldBase, FoldChildrenResult } from "#booking/fold-tree.ts";
import { placeApiOrder } from "#booking/index.ts";
import { buildOrderLines, nodeQuantitiesFor } from "#booking/order-lines.ts";
import { withPaidBookingMetadata } from "#booking/place-order.ts";
import type { BookingTree } from "#booking/tree.ts";
import { apiError } from "#features/api/cors.ts";
import {
  bookingResultResponse,
  resolveCustomPrice,
  validateApiContact,
} from "#features/api/helpers.ts";
import type {
  ApiChildSelection,
  ListingBookingBody,
} from "#features/api/request-schemas.ts";
import { buildTicketListingsWithGroupCapacity } from "#features/public/ticket-listings.ts";
import {
  checkAvailability,
  ctxToBuildTreeInput,
  foldSelectedChildren,
  getTicketContext,
} from "#features/public/ticket-payment.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { requiredMapValue, sumOf } from "#fp";
import type { CheckoutItem } from "#payment/index.ts";
import { priceCheckout } from "#shared/checkout/pricing.ts";
import { mergeListingFields } from "#shared/listings/fields.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import { firstOf } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { type ContactInfo, isPaidListing, type ListingWithCount } from "#types";

const childChoiceFor = (group: readonly ApiChildSelection[]): ChildChoice => {
  const priced = group.find((s) => s.customPrice !== undefined);
  return {
    ...(priced === undefined ? {} : { priceRaw: String(priced.customPrice) }),
    quantity: sumOf((s: ApiChildSelection) => s.quantity)(group),
  };
};

const hasPriceConflict = (group: readonly ApiChildSelection[]): boolean =>
  new Set(group.map((selection) => selection.customPrice)).size > 1;

/** Resolve one parent's submitted child selections into structured child
 * choices for the shared fold. Each submitted slug resolves against the
 * parent's actual children (repeated slugs sum). A slug that is not a child
 * of this parent fails naming it. Repeated entries for one child that disagree
 * on `customPrice` also fail instead of letting one price silently win. */
export const resolveParentChildChoices = (
  ctx: Pick<TicketCtx, "childrenByParentId">,
  parentId: number,
  selections: readonly ApiChildSelection[],
): Result<ReadonlyMap<number, ChildChoice>> => {
  // The parent's resolved children live on the ctx (ONE hydration pass).
  // Build the slug-to-child lookup here. Every caller (a single parent, each
  // member of a package) then reads the ctx the same way rather than
  // re-spelling the map.
  const childBySlug = new Map(
    (ctx.childrenByParentId.get(parentId) ?? []).map((c) => [
      c.listing.slug,
      c,
    ]),
  );
  const unknown = selections.find((s) => !childBySlug.has(s.slug));
  if (unknown) {
    return errorResult(
      apiFaultText(
        paramFault(
          "child",
          "",
          `'${unknown.slug}' is not a child of this listing.`,
        ),
      ),
    );
  }
  const bySlug = Map.groupBy(selections, (selection) => selection.slug);
  const conflict = [...bySlug].find(([, group]) => hasPriceConflict(group));
  if (conflict) {
    return errorResult(
      apiFaultText(
        paramFault(
          "child",
          "",
          `Conflicting prices for '${conflict[0]}'. Send one entry per child with a single price.`,
        ),
      ),
    );
  }
  return okResult(
    new Map(
      [...bySlug].map(([slug, group]) => [
        requiredMapValue(childBySlug, slug).listing.id,
        childChoiceFor(group),
      ]),
    ),
  );
};

/** The shared input to a folded booking: the contact, the chosen date, the
 * fold result, the priced order lines, and the parent's thank-you URL. The
 * URL rides only once the order gains a child. */
type FoldedBookingInput = {
  contact: ContactInfo;
  date: string | null;
  fold: Extract<FoldChildrenResult, { ok: true }>;
  items: CheckoutItem[];
  /** The single parent's configured redirect: a folded order gains a child
   * listing, which the success page's single-listing derivation otherwise
   * drops. Honoured only when set AND a child was actually folded in. A
   * package passes nothing here. */
  parentThankYouUrl?: string;
};

/** Fold the selected children, bailing with the fold's own 400 response: a
 * child the buyer cannot pick, an over-capacity selection, or a conflicting
 * child price. Then build the per-path order lines from the tree with the
 * given node quantities. The standalone parent and package book flows share
 * this fold-then-build seam. */
export const foldAndBuildOrderLines = async (
  ctx: TicketCtx,
  choices: ChildChoices,
  base: FoldBase,
  tree: BookingTree,
  nodeQuantities: Map<string, number>,
): Promise<
  | { fold: Extract<FoldChildrenResult, { ok: true }>; items: CheckoutItem[] }
  | Response
> => {
  const fold = await foldSelectedChildren(ctx, choices, base, tree);
  if (!fold.ok) return apiError(fold.error);
  // The JSON API sells ordinary purchases: the web renewal page is the only
  // surface that carries a renewal context.
  const items = buildOrderLines(
    tree,
    nodeQuantities,
    fold.quantities,
    fold.customPrices,
    fold.dayCount,
    { renewal: false },
  );
  return { fold, items };
};

/** `parentThankYouUrl` exists because a folded child makes the order
 * multi-listing, so the success handler's single-listing-id derivation drops
 * the parent's configured redirect. The paid intent carries it instead.
 *
 * The caller conceals a HIDDEN package's per-path `items`, so the hosted
 * checkout never reveals a concealed member's name. */
const completeFoldedBooking = async (
  input: FoldedBookingInput,
): Promise<Response> => {
  const { contact, date, fold, items, parentThankYouUrl } = input;
  const intent = withPaidBookingMetadata(
    {
      ...contact,
      date,
      items,
      ...(fold.hasCustomisable ? { dayCount: fold.dayCount } : {}),
    },
    {
      allocations: fold.allocations,
      foldedListingCount: fold.listings.length,
      pageListingCount: 1,
      thankYouUrl: parentThankYouUrl,
    },
  );
  const order = priceCheckout(intent);
  return bookingResultResponse(
    await placeApiOrder({
      dayCount: fold.dayCount,
      hasSpots: () =>
        checkAvailability(fold.listings, fold.quantities, date, fold.dayCount),
      intent,
      listings: fold.listings,
      order,
      total: order.total,
    }),
  );
};

/** Validate the folded order's contact fields against the merged parent+child
 * field requirements, then charge or create it via
 * {@link completeFoldedBooking}. The parent and package API booking flows both
 * end here, so the validate-then-complete tail lives once. */
export const finishFoldedBooking = (
  body: Record<string, unknown>,
  paid: boolean,
  order: Omit<FoldedBookingInput, "contact">,
): Promise<Response> | Response => {
  const contact = validateApiContact(
    body,
    mergeListingFields(order.fold.listings.map((e) => e.listing.fields)),
    paid,
  );
  if (contact instanceof Response) return contact;
  return completeFoldedBooking({ ...order, contact });
};

/**
 * Book a parent listing through the JSON API with its required children (per-unit
 * selection, mirroring the web fold). Resolve the chosen child slugs, fold
 * them into a multi-item order, and validate contact fields against the
 * merged parent+child requirements. A paid child can add Square's email. Then
 * charge (multi-item checkout) or create all rows all-or-nothing (free). The
 * parent/child pairing is recomputed at creation, so the parent and its
 * children are stored linked.
 */
export const processParentApiBooking = async (
  listing: ListingWithCount,
  body: ListingBookingBody,
  quantity: number,
  date: string | null,
): Promise<Response> => {
  // The API has no day-count input. A customisable parent (priced by a chosen
  // span its children inherit) therefore cannot be booked here, like a
  // customisable standalone listing.
  if (listing.customisableDays) {
    return apiError("This listing must be booked through the website.");
  }
  const selections = body.children;
  if (selections === null) {
    return apiError(
      "Provide a `children` array of { slug, quantity } totalling the booked quantity.",
    );
  }

  // Build the parent's ticket context (children + availability), then map the
  // submitted child slugs into structured choices for the shared fold.
  const [parentListing] = firstOf(
    await buildTicketListingsWithGroupCapacity([listing]),
    `Missing ticket listing for ${listing.id}`,
  );
  const sharedCtx = await getTicketContext([parentListing]);
  const ctx: TicketCtx = {
    ...sharedCtx,
    listings: [parentListing],
    slugs: [listing.slug],
  };
  const parentChoices = resolveParentChildChoices(ctx, listing.id, selections);
  if (!parentChoices.ok) return apiError(parentChoices.error);

  // A pay-more PARENT carries its own custom price: without seeding it the
  // fold prices the parent at its `unit_price` and undercharges. Resolve it the
  // same way the standalone path does and seed the fold's customPrices map. A
  // fixed-price parent contributes nothing here.
  const parentCustomPrice = resolveCustomPrice(listing, body.customPrice);
  if (parentCustomPrice instanceof Response) return parentCustomPrice;
  const customPrices = new Map<number, number>(
    parentCustomPrice !== undefined ? [[listing.id, parentCustomPrice]] : [],
  );

  const tree = buildBookingTree(ctxToBuildTreeInput(ctx));
  const built = await foldAndBuildOrderLines(
    ctx,
    new Map([[listing.id, parentChoices.value]]),
    {
      customPrices,
      date,
      dayCount: 1,
      hasCustomisable: false,
      quantities: new Map([[listing.id, quantity]]),
    },
    tree,
    nodeQuantitiesFor(tree, new Map([[listing.id, quantity]]), new Map()),
  );
  if (built instanceof Response) return built;
  const { fold, items } = built;
  // Contact fields validate against the MERGED parent+child requirements and the
  // folded paid-ness (a free parent with a paid child still needs Square's email).
  return finishFoldedBooking(
    body,
    fold.listings.some((e) => isPaidListing(e.listing)),
    {
      date,
      fold,
      items,
      // The fold always starts from this single parent, so its configured
      // thank-you URL is the one a folded order otherwise drops.
      parentThankYouUrl: listing.thankYouUrl,
    },
  );
};
