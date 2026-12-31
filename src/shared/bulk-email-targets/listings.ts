/** The two listing-scoped targets: a whole listing, and one day of a listing
 * booked by the day. They share how they name themselves, what they log
 * against, and the query string they are reached by. */

import {
  getAttendeePiiBlobsForListingDay,
  getAttendeePiiBlobsForListings,
  listingAudiencePart,
} from "#db/attendees/pii.ts";
import { dateToRange } from "#db/capacity.ts";
import { projectPart } from "#db/fill-together.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { formatDateLabel } from "#shared/dates/labels.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  BULK_COMPOSE_COPY,
  fixedControl,
  type ListingDayTarget,
  type ListingTarget,
  rawFieldReaders,
  type TargetDescription,
  type TargetSpec,
} from "./types.ts";

/** Resolve a listing id string to a target, or null if invalid/gone. */
const listingTargetFromRaw = async (
  raw: string,
): Promise<ListingTarget | null> => {
  const id = parsePositiveInt(raw);
  if (id === null) return null;
  const listing = await getListingWithCount(id);
  return listing ? { kind: "listing", listingId: id } : null;
};

/** A listing can disappear between the draft and the preview. */
const describeListingAttendees = async (
  target: ListingTarget | ListingDayTarget,
): Promise<TargetDescription> => {
  const listing = await getListingWithCount(target.listingId);
  const narrowing =
    target.kind === "listing-day" ? ` on ${formatDateLabel(target.day)}` : "";
  return {
    targetLabel: listing
      ? `Customers of ${listing.name}${narrowing}`
      : `Listing customers${narrowing}`,
  };
};

/** The query a listing-scoped target is reached by. One day adds its own day to
 * this rather than spelling the listing part out again. */
const listingQuery = (listingId: number): string => `?listing=${listingId}`;

/** Build a compose summary when the scope has at least one emailable attendee. */
const listingComposeSummary = (
  target: ListingTarget | ListingDayTarget,
  privateKey: CryptoKey,
) => {
  const day =
    target.kind === "listing-day" ? dateToRange(target.day) : undefined;
  const audience = listingAudiencePart(target.listingId, privateKey, day);
  return projectPart(audience, async ({ attendeeCount, hasEmail }) => {
    if (!hasEmail) return null;
    const { targetLabel } = await describeListingAttendees(target);
    return { attendeeCount, targetLabel };
  });
};

const listingScoped = {
  composeCopy: BULK_COMPOSE_COPY,
  composeSummaryPart: listingComposeSummary,
  describe: describeListingAttendees,
  logListingId: (target: { listingId: number }): number => target.listingId,
  singleRecipient: false,
} as const;

export const listingSpec: TargetSpec<ListingTarget> = {
  ...listingScoped,
  composeControl: (target) =>
    fixedControl("listingId", String(target.listingId)),
  ...rawFieldReaders(listingTargetFromRaw, {
    form: "listingId",
    query: "listing",
  }),
  loadPiiBlobs: (target) => getAttendeePiiBlobsForListings([target.listingId]),
  toQuery: (target) => listingQuery(target.listingId),
};

// ── One day of a listing ────────────────────────────────────────────

/**
 * Read a day target from a request's params.
 *
 * Naming a `day` field claims the request for this target. A request that
 * carries `day` without a valid day target is refused instead of handed on.
 * If handed on, a blank day will fall through to the whole listing, and a day
 * without a listing will reach the default audience. Both will reach far more
 * people than asked. The whole-listing form omits `day` entirely, so it still
 * falls through to its own target.
 */
const listingDayTargetFrom = async (
  params: URLSearchParams,
  listingKey: string,
): Promise<ListingDayTarget | null | undefined> => {
  const rawDay = params.get("day");
  if (rawDay === null) return;
  const day = rawDay.trim();
  const id = parsePositiveInt((params.get(listingKey) ?? "").trim());
  if (id === null || !isIsoDate(day)) return null;
  const listing = await getListingWithCount(id);
  return listing ? { day, kind: "listing-day", listingId: id } : null;
};

export const listingDaySpec: TargetSpec<ListingDayTarget> = {
  ...listingScoped,
  composeControl: (target) => ({
    fields: [
      ["listingId", String(target.listingId)],
      ["day", target.day],
    ],
    mode: "fixed",
  }),
  fromForm: (form) => listingDayTargetFrom(form, "listingId"),
  fromQuery: (params) => listingDayTargetFrom(params, "listing"),
  loadPiiBlobs: (target) =>
    getAttendeePiiBlobsForListingDay(target.listingId, dateToRange(target.day)),
  toQuery: (target) => `${listingQuery(target.listingId)}&day=${target.day}`,
};
