/**
 * Selection, the count, and the cart are pure CSS (`:checked`, a counter and
 * `:has()`), so the page works with no JavaScript. A script only keeps
 * availability live on top of that.
 *
 * The page is advisory: the booking form stays the authority. An option's
 * demand covers its direct listings and the child units the form auto-folds.
 * Two selections that contend for one child pool therefore show the conflict
 * the form refuses.
 */

import {
  datelessRemainingFromSnapshot,
  judgedByDay,
  loadCapacitySnapshot,
  perDayRemainingFromSnapshot,
} from "#db/attendees/capacity/snapshot.ts";
import { readPart } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  htmlResponse,
  jsonResponse,
  notFoundResponse,
  redirectResponse,
} from "#features/http/response.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import { compact, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { evaluateOrder } from "#shared/order/evaluate.ts";
import type {
  OrderOption,
  OrderOptionState,
  OrderPools,
} from "#shared/order/options.ts";
import {
  orderedSelectionKeys,
  selectedStartDate,
} from "#shared/order/select.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { orderGalleryPage } from "#templates/public/order-gallery.tsx";
import { orderGalleryPart } from "./catalog.ts";
import {
  judgeOrderOptions,
  loadOrderCatalog,
  type OrderCatalog,
} from "./order-catalog.ts";
import { distinctListings } from "./ticket-listings.ts";

const orderUnavailable = async (): Promise<Response | null> => {
  if (!settingsRead.features.site) return redirectResponse("/admin/login");
  if (!settingsRead.orderEnabled) return await notFoundResponse();
  return null;
};

/** The capacity pools the evaluator draws from, resolved for the chosen date
 * or datelessly when none is chosen. Includes remaining stock for each listing
 * and capped group, per day when judged by day or as a running total
 * otherwise. Demand from two selections on a shared pool adds up. One snapshot
 * covers every span the options' judged demand occupies, and each option is
 * judged over its own span. */
const loadOrderPools = async (
  catalog: OrderCatalog,
  options: readonly OrderOption[],
  date: string | null,
): Promise<OrderPools> => {
  const involved = distinctListings([
    ...catalog.ticketListings.map((info) => info.listing),
    ...catalog.packages.flatMap((pkg) => pkg.members),
    // The folded children join the pools: their remaining (and their groups'
    // remaining) is what the folded demand draws from.
    ...catalog.childListings,
  ]);
  const widestSpanDays = Math.max(
    1,
    ...options.flatMap((option) => [...option.spanDaysByListingId.values()]),
  );
  const snapshot =
    date !== null && catalog.dateSnapshot
      ? catalog.dateSnapshot
      : await loadCapacitySnapshot(
          involved,
          date,
          widestSpanDays,
          catalog.groups,
        );
  const dateless = involved.filter(
    (listing) => !judgedByDay(listing, snapshot),
  );
  return {
    days: snapshot.days,
    groupIdsByListingId: snapshot.membership,
    remainingByGroupDay: snapshot.groupByDay,
    remainingByGroupId: snapshot.datelessGroupRemaining,
    remainingByListingDay: perDayRemainingFromSnapshot(snapshot, involved),
    remainingByListingId: datelessRemainingFromSnapshot(dateless, snapshot),
  };
};

type OrderEvaluation = {
  states: Map<string, OrderOptionState>;
  /** Whether any option can only be judged once a date is chosen. */
  anyNeedsDate: boolean;
  dateNeeded: boolean;
};

/** Evaluate the request's selection against the catalog. */
const evaluateRequest = async (
  catalog: OrderCatalog,
  date: string | null,
  selectedKeys: string[],
): Promise<OrderEvaluation> => {
  // The judge reads holidays only when a date is chosen. Without one it
  // answers in the form's render phase, which is date-less.
  const holidays = date === null ? [] : catalog.holidays;
  const options = judgeOrderOptions(catalog, date, holidays);
  const pools = await loadOrderPools(catalog, options, date);
  const states = evaluateOrder(options, pools, selectedKeys, date !== null);
  const dateNeeded =
    date === null &&
    selectedKeys.some((key) =>
      options.some((option) => option.key === key && option.needsDate),
    );
  return {
    anyNeedsDate: options.some((option) => option.needsDate),
    dateNeeded,
    states,
  };
};

/** The user-facing label for a card's live state. Exhaustive over every state
 * kind — a new kind must decide its label here (a missing case is a compile
 * error), never silently show none. A selected or plainly-available card
 * needs no label. */
const stateLabel = (state: OrderOptionState): string => {
  switch (state.kind) {
    case "blocked":
      return t("public.order.remove_to_add", { name: state.byName });
    case "needs_date":
      return t("public.order.pick_date_to_see");
    case "unavailable":
      return t("public.sold_out");
    case "selected":
    case "available":
      return "";
  }
};

/**
 * NOTHING selected is dropped, not even a sold-out pick. The booking page and
 * its submit are the availability authority, so a sold-out slug goes through
 * without a pre-fill and never disappears.
 *
 * A package needs no `?q_` pre-fill: its count selector already defaults to one
 * bundle. Returns null when no selected key names a catalog item at all.
 */
const bookingUrlFor = (
  catalog: OrderCatalog,
  selectedKeys: string[],
  date: string | null,
): string | null => {
  const listingById = new Map(
    catalog.ticketListings.map((info) => [info.listing.id, info]),
  );
  const packageByGroupId = new Map(
    catalog.packages.map((pkg) => [pkg.group.id, pkg]),
  );
  const chosen = compact(
    selectedKeys.map((key) => {
      const [kind = "", rawId = ""] = key.split(":");
      const id = Number(rawId);
      if (kind === "listing") {
        const info = listingById.get(id);
        return info === undefined
          ? null
          : {
              prefill:
                !info.isSoldOut &&
                !info.isClosed &&
                info.maxPurchasable >= info.listing.minQuantity
                  ? `q_${info.listing.id}=${info.listing.minQuantity}`
                  : null,
              slug: info.listing.slug,
            };
      }
      const pkg = packageByGroupId.get(id);
      return pkg === undefined ? null : { prefill: null, slug: pkg.group.slug };
    }),
  );
  if (chosen.length === 0) return null;
  const query = [
    ...compact(chosen.map((item) => item.prefill)),
    ...(date === null ? [] : [`date=${date}`]),
  ];
  return `/ticket/${chosen.map((item) => item.slug).join("+")}${
    query.length > 0 ? `?${query.join("&")}` : ""
  }`;
};

/** A selection with no valid item falls back to the full gallery. */
const showGallery = async (
  catalog: OrderCatalog,
  evaluation: OrderEvaluation,
) => {
  const { attributesByListing, nav } =
    catalog.gallery ??
    (await readPart(
      orderGalleryPart(catalog.ticketListings.map((info) => info.listing.id)),
    ));
  return htmlResponse(
    orderGalleryPage(
      catalog.ticketListings,
      catalog.packages,
      {
        anyNeedsDate: evaluation.anyNeedsDate,
        // The evaluator judges every option, and cards render only options.
        labelFor: (key) => stateLabel(requiredMapValue(evaluation.states, key)),
      },
      nav,
      settingsRead.websiteTitle,
      settingsRead.orderIntroText || null,
      attributesByListing,
      catalog.holidays,
    ),
  );
};

/**
 * GET /order/availability — the live evaluation behind the gallery's greying,
 * as JSON keyed by option key. It reveals nothing the gallery does not already
 * show. Only rendered options are judged, no numbers are returned, and a
 * "blocked" label only names an item the visitor selected.
 */
const orderAvailability = (evaluation: OrderEvaluation) =>
  jsonResponse({
    dateNeeded: evaluation.dateNeeded,
    states: Object.fromEntries(
      [...evaluation.states].map(([key, state]) => [
        key,
        { label: stateLabel(state), state: state.kind },
      ]),
    ),
  });

const loadCatalogFor = (
  gallery: boolean,
  date: string | null,
  selectedKeys: readonly string[],
): Promise<OrderCatalog> =>
  loadOrderCatalog({
    date,
    gallery: gallery && selectedKeys.length === 0,
    ...(gallery && selectedKeys.length > 0 ? { preloadDate: null } : {}),
  });

/** The redirect uses the card limits, not the full availability ledger. */
const orderHandler =
  (surface: "gallery" | "availability") =>
  async (request: Request): Promise<Response> => {
    const blocked = await orderUnavailable();
    if (blocked) return blocked;
    const params = new URL(request.url).searchParams;
    const date = selectedStartDate(params) || null;
    const selectedKeys = orderedSelectionKeys(params);
    const gallery = surface === "gallery";
    const catalog = await loadCatalogFor(gallery, date, selectedKeys);
    if (gallery && selectedKeys.length) {
      const url = bookingUrlFor(catalog, selectedKeys, date);
      if (url !== null) return redirectResponse(url);
    }
    const evaluation = await evaluateRequest(catalog, date, selectedKeys);
    return gallery
      ? showGallery(catalog, evaluation)
      : orderAvailability(evaluation);
  };

/** Route public order requests. */
export const routeOrder = createRouter(
  defineRoutes({
    [PUBLIC_PAGES.order.get]: orderHandler("gallery"),
    "GET /order/availability": orderHandler("availability"),
  }),
);
