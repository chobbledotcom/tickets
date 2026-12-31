import { zip } from "@std/collections/zip";
import * as v from "valibot";
import { childActive, childOpen, fixedParentDays } from "#booking/model.ts";
import { checkLinesCapacity } from "#db/attendees/capacity/checks.ts";
import { apiError, apiResponse } from "#features/api/cors.ts";
import {
  type ListingChoices,
  withGuardedListing,
} from "#features/api/guards.ts";
import {
  buildChildPublicListings,
  toPublicDiscoveryListings,
  toPublicListing,
} from "#features/api/public-listing.ts";
import { getActiveHolidays } from "#features/holidays/db.ts";
import { isRegistrationClosed } from "#features/http/format.ts";
import { keepDatesSomeChildCanServe } from "#features/public/booking-dates.ts";
import { loadPackageCatalog } from "#features/public/catalog.ts";
import { publicGroupListItem } from "#features/public/group-members.ts";
import { requiredMapValue } from "#fp";
import { capacityDateFor } from "#shared/capacity/rules.ts";
import {
  getAvailableDates,
  getBookableStartDates,
} from "#shared/dates/index.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import {
  paramOr,
  parseParams,
  singleParam,
} from "#shared/validation/params.ts";
import { blankOr } from "#shared/validation/string.ts";

const AvailabilityQuerySchema = v.object({
  date: paramOr(v.pipe(v.string(), v.nonEmpty()), null),
  quantity: singleParam(
    blankOr(PositiveIntSchema, 1),
    "Quantity must be a positive whole number",
  ),
});

/** GET /api/listings — list active, non-hidden listings */
export const handleListListings = async (): Promise<Response> => {
  const catalog = await loadPackageCatalog();
  const listings = toPublicDiscoveryListings(catalog);
  const packages = catalog.packageGroups.map(publicGroupListItem);
  return apiResponse({ listings, packages });
};

const servableDailyDates = async ({
  listing,
  children,
  holidays,
}: ListingChoices) => {
  if (!children.length)
    return getAvailableDates(listing, await getActiveHolidays());
  return keepDatesSomeChildCanServe(
    getAvailableDates(listing, holidays),
    children,
    {
      fixedDays: fixedParentDays(listing),
      holidays,
    },
  );
};

export const handleGetListing = withGuardedListing(
  "detail",
  async (_request, choices) => {
    const { listing, isSoldOutParent, remaining, holidays } = choices;
    const dates =
      listing.listingType === "daily"
        ? await servableDailyDates(choices)
        : undefined;
    const detail = toPublicListing(
      listing,
      isRegistrationClosed(listing),
      dates,
      remaining,
    );
    const children = buildChildPublicListings(choices.children, holidays);
    return apiResponse({
      listing: {
        ...detail,
        ...(children.length ? { children } : {}),
        ...(isSoldOutParent ? { isSoldOut: true, maxPurchasable: 0 } : {}),
      },
    });
  },
);

/** Children are alternatives, not a cart. Check their limits independently. */
const availableChoices = async (
  { listing, children, holidays }: ListingChoices,
  date: string | null,
  quantity: number,
) => {
  const eligible = children.filter(
    (child) =>
      childActive(child) &&
      childOpen(child) &&
      (child.listing.listingType !== "daily" ||
        !date ||
        getBookableStartDates(child.listing, holidays).includes(date)),
  );
  const lines = [listing, ...eligible.map((child) => child.listing)].map(
    ({ id, durationDays, listingType }) => ({
      date: capacityDateFor(listingType, date),
      durationDays,
      listingId: id,
      quantity,
    }),
  );
  const fits = await checkLinesCapacity(lines);
  const byListing = new Map(
    zip(
      lines.map((line) => line.listingId),
      fits,
    ),
  );
  const available = requiredMapValue(byListing, listing.id);
  if (!children.length) return { available };
  return {
    available,
    children: children.map(({ listing: child }) => ({
      available: byListing.get(child.id) === true,
      slug: child.slug,
    })),
  };
};

export const handleCheckAvailability = withGuardedListing(
  "availability",
  async (request, choices) => {
    if (choices.isSoldOutParent) return apiResponse({ available: false });
    const parsed = parseParams(request, AvailabilityQuerySchema);
    if (!parsed.ok) return apiError(parsed.error, 400);
    const { date, quantity } = parsed.value;
    if (
      choices.listing.listingType === "daily" &&
      date &&
      !(await servableDailyDates(choices)).includes(date)
    ) {
      return apiResponse({ available: false });
    }
    return apiResponse(await availableChoices(choices, date, quantity));
  },
);
