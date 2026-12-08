import { buildBookingTree } from "#booking/build-tree.ts";
import type { FoldBase, FoldChildrenResult } from "#booking/fold-tree.ts";
import { buildOrderLines, nodeQuantitiesFor } from "#booking/order-lines.ts";
import { placeOrder } from "#booking/place-order.ts";
import {
  type BookingTree,
  childPriceFieldName,
  childQuantityFieldName,
} from "#booking/tree.ts";
import { requiredMapValue, sumOf } from "#fp";
import { startActiveCheckout } from "#payment/checkout-outcome.ts";
import { apiError } from "#routes/api/cors.ts";
import {
  bookingResultResponse,
  resolveCustomPrice,
  toFormParams,
} from "#routes/api/helpers.ts";
import type {
  ApiChildSelection,
  ListingBookingBody,
} from "#routes/api/request-schemas.ts";
import { buildTicketListingsWithGroupCapacity } from "#routes/public/ticket-listings.ts";
import {
  checkAvailability,
  ctxToBuildTreeInput,
  foldSelectedChildren,
  getTicketContext,
} from "#routes/public/ticket-payment.ts";
import type { TicketCtx } from "#routes/public/types.ts";
import { getBaseUrl } from "#routes/url.ts";
import { reserveApiOrder } from "#shared/booking.ts";
import { priceCheckout } from "#shared/checkout-pricing.ts";
import type { FormParams } from "#shared/form-data.ts";
import { mergeListingFields } from "#shared/listing-fields.ts";
import type { CheckoutIntent, CheckoutItem } from "#shared/payments.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  extractContact,
  type TicketFormValues,
  tryValidateTicketFields,
} from "#templates/fields/ticket.ts";
import { type ContactInfo, isPaidListing, type ListingWithCount } from "#types";

const childFormEntries = (
  parentId: number,
  childId: number,
  price: number | undefined,
  group: readonly ApiChildSelection[],
): [string, string][] => {
  const qty = sumOf((s: ApiChildSelection) => s.quantity)(group);
  const qtyEntry: [string, string] = [
    childQuantityFieldName(parentId, childId),
    String(qty),
  ];
  return price === undefined
    ? [qtyEntry]
    : [[childPriceFieldName(parentId, childId), String(price)], qtyEntry];
};

/** Translate one parent's resolved child selections into the `childQty*` /
 * `childPrice*` fields the shared fold reads on `form`. Each submitted slug
 * resolves against the parent's actual children (repeated slugs sum). A slug
 * that is not a child of this parent earns a 400 naming it. Repeated entries
 * for one child that disagree on the pay-more `customPrice` also earn a 400.
 * Null means the fields were applied cleanly. */
export const applyChildSelectionsToForm = (
  form: FormParams,
  ctx: Pick<TicketCtx, "childrenByParentId">,
  parentId: number,
  selections: ApiChildSelection[],
): Response | null => {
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
    return apiError(`'${unknown.slug}' is not a child of this listing.`);
  }
  // The fold stores ONE `childPrice*` per child for its whole quantity. Two
  // entries for one child cannot both be honoured when their `customPrice`
  // values differ (or one sets a price and another leaves it default). A
  // plain `form.set` lets the last entry's price win and books every unit at
  // it. Track each child's submitted price and reject a conflict with a 400
  // rather than charging the wrong amount. A single aggregated entry, or
  // repeats agreeing on the price, is accepted.
  const byChild = Map.groupBy(
    selections,
    (selection) => requiredMapValue(childBySlug, selection.slug).listing.id,
  );
  const grouped = [...byChild].map(([childId, group]) => {
    const [first] = firstOf(group, "Grouped child selection is empty");
    return { childId, first, group };
  });
  const conflict = grouped.find(({ first, group }) =>
    group.some((selection) => selection.customPrice !== first.customPrice),
  );
  if (conflict) {
    return apiError(
      `Conflicting prices for '${conflict.first.slug}'. Send one entry per child with a single price.`,
    );
  }
  const entries = grouped.flatMap(({ childId, first, group }) =>
    childFormEntries(parentId, childId, first.customPrice, group),
  );
  for (const [key, value] of entries) {
    // single-assignment-ignore: FormParams extends URLSearchParams and sets fields in place
    form.set(key, value);
  }
  return null;
};

/** The shared input to a folded booking: the contact, the chosen date, the
 * fold result, the priced order lines, and the parent's thank-you URL. The
 * URL rides only once the order gains a child. Both
 * {@link foldedIntent} and {@link completeFoldedBooking} read from this one
 * shape. The parent and package API booking flows therefore pass the same
 * bundle rather than re-spelling five parameters. */
type FoldedBookingInput = {
  contact: ContactInfo;
  date: string | null;
  fold: Extract<FoldChildrenResult, { ok: true }>;
  items: CheckoutItem[];
  /** The single parent's configured redirect: a folded order gains a child
   * listing, which the success page's single-listing derivation otherwise
   * drops. Honoured only when set AND a child was actually folded in (see
   * {@link foldedIntent}). A package passes nothing here. */
  parentThankYouUrl?: string;
};

/** The checkout intent for a folded order ({@link completeFoldedBooking}). The
 * chosen span rides only when a folded line is customisable. The webhook then
 * reprices and dates the booking by day count rather than defaulting to 1.
 * This mirrors the web path's conditional `dayCount` on its intent. */
const foldedIntent = (input: FoldedBookingInput): CheckoutIntent => {
  const { contact, date, fold, items, parentThankYouUrl } = input;
  return {
    ...contact,
    // Carry the per-(child,parent) allocations so the paid session signs them.
    // The webhook's edge-drift revalidation can then detect a parent-to-child
    // edge removed or re-parented mid-payment. buildMetadata omits an empty
    // array.
    allocations: fold.allocations,
    date,
    // Each package member line already carries its group id, signed per line as
    // the item's edge tag.
    items,
    ...(fold.hasCustomisable ? { dayCount: fold.dayCount } : {}),
    // Carry the parent's thank-you URL only once a child was actually folded in
    // (the order gained a listing). A multi-listing order cannot recover it
    // from the booked listing ids. A degenerate single-listing fold still
    // resolves the same URL by the success handler's default rule.
    ...(parentThankYouUrl && fold.listings.length > 1
      ? { thankYouUrl: parentThankYouUrl }
      : {}),
  };
};

/** Fold the selected children, bailing with the fold's own 400 response: a
 * child the buyer cannot pick, an over-capacity selection, or a conflicting
 * child price. Then build the per-path order lines from the tree with the
 * given node quantities. The standalone parent and package book flows share
 * this fold-then-build seam. */
export const foldAndBuildOrderLines = async (
  ctx: TicketCtx,
  form: FormParams,
  base: FoldBase,
  tree: BookingTree,
  nodeQuantities: Map<string, number>,
): Promise<
  | { fold: Extract<FoldChildrenResult, { ok: true }>; items: CheckoutItem[] }
  | Response
> => {
  const fold = await foldSelectedChildren(ctx, form, base, tree);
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

/** Validate a folded order's contact fields against the merged parent+child
 * field requirements, mapping a validation failure to a 400 response. The paid
 * flag is the caller's. The parent path reads paid-ness from the folded
 * listings (a standard listing's settings). The package path reads it from the
 * priced order lines (a package override can flip a member's paid-ness). */
const validateFoldedFields = (
  form: FormParams,
  fold: Extract<FoldChildrenResult, { ok: true }>,
  paid: boolean,
): TicketFormValues | Response =>
  tryValidateTicketFields(
    form,
    mergeListingFields(fold.listings.map((e) => e.listing.fields)),
    (msg) => apiError(msg),
    paid,
  );

/** Validate the folded order's contact fields, then charge or create it via
 * {@link completeFoldedBooking}. The parent and package API booking flows both
 * end here, so the validate-then-complete tail lives once. */
export const finishFoldedBooking = async (
  request: Request,
  form: FormParams,
  paid: boolean,
  order: Omit<FoldedBookingInput, "contact">,
): Promise<Response> => {
  const valResult = validateFoldedFields(form, order.fold, paid);
  if (valResult instanceof Response) return valResult;
  return completeFoldedBooking(request, {
    ...order,
    contact: extractContact(valResult),
  });
};

/** `parentThankYouUrl` exists because a folded child makes the order
 * multi-listing, so the success handler's single-listing-id derivation drops
 * the parent's configured redirect. The paid intent carries it instead.
 *
 * The caller conceals a HIDDEN package's per-path `items`, so the hosted
 * checkout never reveals a concealed member's name. */
const completeFoldedBooking = async (
  request: Request,
  input: FoldedBookingInput,
): Promise<Response> => {
  const { contact, date, fold, items } = input;
  const intent = foldedIntent(input);
  const order = priceCheckout(intent);
  const placed = await placeOrder({
    // A parent or child that already used up its capacity is sold out before
    // a checkout starts. The webhook cannot create such an order.
    hasSpots: () =>
      checkAvailability(fold.listings, fold.quantities, date, fold.dayCount),
    intent,
    reserve: () =>
      reserveApiOrder(
        {
          allocations: fold.allocations,
          contact,
          date,
          dayCount: fold.dayCount,
          items,
          listings: fold.listings,
        },
        order,
      ),
    startCheckout: () => startActiveCheckout(intent, getBaseUrl(request)),
    total: order.total,
  });
  return bookingResultResponse(placed);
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
  request: Request,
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
  // submitted child slugs onto the fold's per-child quantity form.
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
  const form = toFormParams(body);
  const selectionError = applyChildSelectionsToForm(
    form,
    ctx,
    listing.id,
    selections,
  );
  if (selectionError) return selectionError;

  // A pay-more PARENT carries its own custom price: without seeding it the
  // fold prices the parent at its `unit_price` and undercharges. Resolve it the
  // same way the standalone path does and seed the fold's customPrices map. A
  // fixed-price parent contributes nothing here.
  const parentCustomPrice = resolveCustomPrice(listing, form);
  if (parentCustomPrice instanceof Response) return parentCustomPrice;
  const customPrices = new Map<number, number>(
    parentCustomPrice !== undefined ? [[listing.id, parentCustomPrice]] : [],
  );

  const tree = buildBookingTree(ctxToBuildTreeInput(ctx));
  const built = await foldAndBuildOrderLines(
    ctx,
    form,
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
    request,
    form,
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
