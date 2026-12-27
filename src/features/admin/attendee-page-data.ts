/**
 * Data loaders for the attendee entity page — everything the
 * tabs and the create form need, factored so each tab loads only its own
 * data. The submit handlers live in attendee-form-routes.ts. The page
 * definition lives in attendee-page.ts. This module is the seam between
 * them, so neither imports the other.
 */

import {
  answeredListingsPart,
  type ExistingLine,
  existingListingIds,
} from "#db/attendees/atomic-update.ts";
import { orderMoneyPart } from "#db/attendees/balance.ts";
import {
  type AttendeeCoreBundle,
  attendeeCorePart,
} from "#db/attendees/page-read.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { packagePathsPart } from "#db/groups.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import {
  getAllListings,
  requireListingsWithCountsByIds,
} from "#db/listings/records.ts";
import type { RefundPaymentReferenceSet } from "#db/payment-references.ts";
import type { BookedAnswer, QuestionWithAnswers } from "#db/question-types.ts";
import { settingsRead } from "#db/settings/read.ts";
import { editLineAnswerFieldsPart } from "#features/admin/attendee-form-answers.ts";
import { resolveSharedDates } from "#features/admin/attendee-form-dates.ts";
import type {
  AttendeeFormLine,
  ParsedAttendeeForm,
} from "#features/admin/attendee-form-model.ts";
import { attendeeBalanceNotice } from "#features/admin/attendee-form-validation.ts";
import type { EditQuestions } from "#features/admin/attendee-questions.ts";
import { bookingWarningsPart } from "#features/admin/booking-warnings.ts";
import { refundWorkRemains } from "#features/admin/refunds/candidates.ts";
import { attendeeLogisticsPart } from "#features/logistics/attendee-logistics.ts";
import { attendeeStatusesPart } from "#features/statuses/db.ts";
import { byId, fieldById, filter, requiredMapValue } from "#fp";
import { BLANK_CONTACT_INFO, pickContactInfo } from "#shared/contact-info.ts";
import type { FormParams } from "#shared/form-data.ts";
import { groupToNestedMap } from "#shared/nested-map.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { taxSavePlanPart } from "#shared/tax/save.ts";
import type { AttendeeFormTemplateData } from "#templates/admin/attendee-form/types.ts";
import type { Attendee, ListingWithCount } from "#types";

/** An attendee plus its booking rows, booked listing metadata, payment
 * references, and invoices — loaded in one round trip and shared by all tabs. */
export type LoadedAttendee = AttendeeCoreBundle & {
  readonly canRefund: boolean;
};

/** Whether the attendee still holds a real (quantity > 0) booking on this exact
 * listing. Read from the lines the page has already loaded. */
const holdsRealLineOn = (
  existing: readonly ExistingLine[],
  listingId: number,
): boolean =>
  existing.some(
    ({ booking }) => booking.listing_id === listingId && booking.quantity > 0,
  );

/** Whether the page can offer a refund: automatic payment money that still has
 * work left, against a booking the attendee really holds. */
const refundIsOffered = (
  attendee: Attendee,
  paymentReferences: RefundPaymentReferenceSet,
  existing: readonly ExistingLine[],
): boolean =>
  paymentReferences.kind === "complete" &&
  paymentReferences.references.length > 0 &&
  refundWorkRemains(attendee, paymentReferences.references) &&
  holdsRealLineOn(existing, attendee.listing_id);

export const withRefundOffer = (
  bundle: AttendeeCoreBundle,
): LoadedAttendee => ({
  ...bundle,
  canRefund: refundIsOffered(
    bundle.attendee,
    bundle.paymentReferences,
    bundle.existing,
  ),
});

/** A missing customer has no edit form. */
export const loadAttendeeForEdit = async (
  id: number,
): Promise<LoadedAttendee | null> => {
  const key = await requireRequestPrivateKey();
  const record = await readPart(attendeeCorePart(id, key));
  return record === null ? null : withRefundOffer(record);
};

/** Listings to render rows for: every active listing, plus any inactive listing
 * the attendee already books. The existing inactive registration then still
 * shows its quantity and can be edited. Active first, then inactive-booked. */
export const getRenderListings = async (
  existing: ExistingLine[],
): Promise<ListingWithCount[]> => {
  const all = await getAllListings();
  const active = filter((l: ListingWithCount) => l.active)(all);
  const bookedIds = new Set(existingListingIds(existing));
  const inactiveBooked = filter(
    (l: ListingWithCount) => !l.active && bookedIds.has(l.id),
  )(all);
  return [...active, ...inactiveBooked];
};

/** One package path an editor line can book through. The path names the
 * package, the member listings it books, and each member's per-unit price
 * override (absent = the listing's own price). Loaded once per form render. */
export type PackagePath = {
  groupId: number;
  packageName: string;
  memberListingIds: number[];
  memberPrices: Map<number, number>;
};

export const loadPackagePaths = (): Promise<PackagePath[]> =>
  readPart(packagePathsPart());

/** The packages each listing can book through, with each path's price
 * override. The parser validates a blank line's chosen path against this map
 * and prices the manual-add ledger from it. */
export const packagesByListingIdFrom = (
  paths: PackagePath[],
): Map<number, Map<number, number | null>> =>
  groupToNestedMap(
    (entry: { groupId: number; listingId: number; price: number | null }) =>
      entry.listingId,
    (entry) => [entry.groupId, entry.price] as const,
  )(
    paths.flatMap((path) =>
      path.memberListingIds.map((listingId) => ({
        groupId: path.groupId,
        listingId,
        price: path.memberPrices.get(listingId) ?? null,
      })),
    ),
  );

/** An editor line for one EXISTING booking row, on that row's own path. */
const lineForExistingRow = (
  existing: ExistingLine,
  listingsById: Map<number, ListingWithCount>,
  packagePrice: number | null,
): AttendeeFormLine => ({
  existingBooking: existing.booking,
  fault: null,
  key: existing.key,
  // A stored row's listing always renders: booked inactive listings are in the
  // render set, and deleting a listing deletes its rows.
  listing: requiredMapValue(listingsById, existing.booking.listing_id),
  listingId: existing.booking.listing_id,
  // A stored quantity-0 line renders with the "no quantity" box ticked.
  noQuantity: existing.booking.quantity === 0,
  packageGroupId: existing.booking.package_group_id,
  packagePrice,
  parentListingId: existing.booking.parent_listing_id,
  priceRaw: "",
  quantity: existing.booking.quantity,
});

/** Logistics needs the booked paths, not blank editor rows or package prices. */
export const storedFormLines = async ({ existing }: LoadedAttendee) => {
  if (!settingsRead.features.logistics) return [];
  const listings = await requireListingsWithCountsByIds(
    existingListingIds(existing),
  );
  const listingsById = byId(listings);
  return existing.map((row) => lineForExistingRow(row, listingsById, null));
};

/** A blank editor line: give it a quantity to book `listing` through
 * `packageGroupId` (0 = the listing's own standalone row). */
const blankLine = (
  listing: ListingWithCount,
  packageGroupId: number,
  packagePrice: number | null,
  quantity: number,
): AttendeeFormLine => ({
  existingBooking: null,
  fault: null,
  key: "",
  listing,
  listingId: listing.id,
  noQuantity: false,
  packageGroupId,
  packagePrice,
  parentListingId: 0,
  priceRaw: "",
  quantity,
});

/** Build the editor's lines: one per EXISTING row (in stored order). Then a
 * blank standalone line for every rendered listing without a standalone row.
 * Then a blank line per unbooked (package, member) path. Every booking path a
 * public buyer can take is then one quantity box away, with the blank lines
 * tucked behind the pure-CSS toggles. */
const buildFormLines = (
  renderListings: ListingWithCount[],
  existing: ExistingLine[],
  packagePaths: PackagePath[],
  preselectedQty: Map<number, number>,
): AttendeeFormLine[] => {
  const listingsById = byId(renderListings);
  const pricesByListingId = packagesByListingIdFrom(packagePaths);
  const priceOfPath = (listingId: number, groupId: number): number | null =>
    groupId > 0
      ? (pricesByListingId.get(listingId)?.get(groupId) ?? null)
      : null;
  const rowLines = existing.map((row) =>
    lineForExistingRow(
      row,
      listingsById,
      priceOfPath(row.booking.listing_id, row.booking.package_group_id),
    ),
  );
  const slotTaken = new Set(
    existing.map(
      (row) => `${row.booking.listing_id}|${row.booking.package_group_id}`,
    ),
  );
  const standaloneBlanks = renderListings
    .filter((listing) => !slotTaken.has(`${listing.id}|0`))
    .map((listing) =>
      blankLine(listing, 0, null, preselectedQty.get(listing.id) ?? 0),
    );
  const packageBlanks = packagePaths.flatMap((path) =>
    path.memberListingIds
      .filter((listingId) => !slotTaken.has(`${listingId}|${path.groupId}`))
      .flatMap((listingId) => {
        const listing = listingsById.get(listingId);
        return listing
          ? [
              blankLine(
                listing,
                path.groupId,
                priceOfPath(listingId, path.groupId),
                0,
              ),
            ]
          : [];
      }),
  );
  return [...rowLines, ...standaloneBlanks, ...packageBlanks];
};

/** Build a create-mode form: a blank standalone line per active listing
 * (quantity from any pre-selection), a blank line per package path. The
 * shared start date comes from the deep link. */
export const buildCreateForm = (
  renderListings: ListingWithCount[],
  packagePaths: PackagePath[],
  preselectedQty: Map<number, number>,
  startDate: string,
): ParsedAttendeeForm => ({
  ...BLANK_CONTACT_INFO,
  dayCount: 1,
  lines: buildFormLines(renderListings, [], packagePaths, preselectedQty),
  returnUrl: "",
  startDate,
  statusId: null,
});

/** Build the edit-mode form from a loaded attendee + its bookings, seeding the
 * shared range from the existing daily bookings. */
export const buildEditFormFromAttendee = (
  attendee: Attendee,
  existing: ExistingLine[],
  renderListings: ListingWithCount[],
  packagePaths: PackagePath[],
): { parsed: ParsedAttendeeForm; hasMixedTimings: boolean } => {
  const shared = resolveSharedDates(
    existing.map((e) => e.booking),
    fieldById("listingType")(renderListings),
  );
  return {
    hasMixedTimings: shared.hasMixedTimings,
    parsed: {
      ...pickContactInfo(attendee),
      dayCount: shared.dayCount,
      lines: buildFormLines(renderListings, existing, packagePaths, new Map()),
      returnUrl: "",
      startDate: shared.startDate,
      statusId: attendee.status_id,
    },
  };
};

/** How many entries the Overview preview shows before "view all". */
export const ATTENDEE_LOG_PREVIEW = 3;

interface BuildTemplateDataOpts {
  atBooking?: BookedAnswer[] | undefined;
  attendeeError?: string | null | undefined;
  dateError?: string | null | undefined;
  formError?: string | null | undefined;
  hasMixedTimings?: boolean | undefined;
  lineAnswerInput?: FormParams | undefined;
  mixedTimingsReplacing?: boolean | undefined;
  questions?: QuestionWithAnswers[] | undefined;
  returnUrl?: string | undefined;
  saveError?: string | undefined;
  selectedAnswerIds?: number[] | undefined;
  selectedTextAnswers?: Map<number, string> | undefined;
}

type StoredForm = { attendee: Attendee; assigned: EditQuestions["assigned"] };

/** An inactive parent can be absent from the form but present in the catalogue. */
const parentNames = async (lines: AttendeeFormLine[]) => {
  const ids = new Set(
    lines.map((line) => line.parentListingId).filter((id) => id > 0),
  );
  if (!ids.size) return new Map<number, string>();
  const listings = await getAllListings();
  return fieldById("name")(listings.filter((listing) => ids.has(listing.id)));
};

const templateOptions = (opts: BuildTemplateDataOpts) => ({
  atBooking: opts.atBooking ?? [],
  attendeeError: opts.attendeeError ?? null,
  dateError: opts.dateError ?? null,
  formError: opts.formError ?? null,
  hasMixedTimings: opts.hasMixedTimings ?? false,
  mixedTimingsReplacing: opts.mixedTimingsReplacing ?? false,
  questions: opts.questions ?? [],
  returnUrl: opts.returnUrl,
  saveError: opts.saveError,
  selectedAnswerIds: opts.selectedAnswerIds ?? [],
  selectedTextAnswers: opts.selectedTextAnswers ?? new Map(),
});

/** Only saved lines can have answers. The tax and answer guards require
 * the primary for the whole batch. */
const storedFormPart = (
  { attendee, assigned }: StoredForm,
  parsed: ParsedAttendeeForm,
  opts: BuildTemplateDataOpts,
) => {
  const rows = parsed.lines.flatMap(({ existingBooking }) =>
    existingBooking === null ? [] : [existingBooking],
  );
  return combinePageParts(
    {
      answered: answeredListingsPart(attendee.id, rows),
      fields: editLineAnswerFieldsPart(
        attendee.id,
        rows,
        assigned,
        opts.lineAnswerInput,
      ),
      money: orderMoneyPart(attendee.id),
      tax: taxSavePlanPart(attendee.id),
    },
    ({ answered, fields, money, tax }) => ({
      ...money,
      holdsLineAnswers: answered.length > 0,
      lineAnswerFields: fields,
      remainingBalance: attendee.remaining_balance,
      taxPreview: tax.preview,
    }),
  );
};

export const buildTemplateDataWithExtra = async <Extra>({
  paths,
  parsed,
  stored,
  opts,
  extra,
}: {
  paths: PackagePath[];
  parsed: ParsedAttendeeForm;
  stored: StoredForm | null;
  opts: BuildTemplateDataOpts;
  extra: PagePart<Extra>;
}): Promise<{ data: AttendeeFormTemplateData; extra: Extra }> => {
  const attendee = stored?.attendee ?? null;
  const options = templateOptions(opts);
  const [
    { extra: extraValue, logistics, order, statuses, warnings },
    parentNamesById,
  ] = await Promise.all([
    readPage({
      extra,
      logistics: attendeeLogisticsPart(parsed.lines, attendee),
      order: stored ? storedFormPart(stored, parsed, opts) : knownPart(null),
      statuses: attendeeStatusesPart,
      warnings: bookingWarningsPart(parsed, attendee?.id),
    }),
    parentNames(parsed.lines),
    addPageImageUrls(options.questions.map((question) => question.text)),
  ]);
  return {
    data: {
      ...options,
      attendee,
      balanceNotice: order
        ? attendeeBalanceNotice(
            statuses.find((status) => status.id === parsed.statusId) ?? null,
            order.remainingBalance,
            order.fullPrice,
            order.depositPaid,
          )
        : null,
      currency: settingsRead.currency,
      // The shared date range only affects daily listings. The form's rendered
      // lines cover every active listing plus any inactive one this attendee
      // already books. A daily line here is exactly when the dates matter.
      hasDailyListings: parsed.lines.some(
        (l) => l.listing?.listingType === "daily",
      ),
      holdsLineAnswers: order?.holdsLineAnswers ?? false,
      lineAnswerFields: order?.lineAnswerFields ?? [],
      lineWarnings: warnings.byListing,
      logistics,
      mode: stored ? "edit" : "create",
      packageNamesById: new Map(
        paths.map((path) => [path.groupId, path.packageName]),
      ),
      parentNamesById,
      parsed,
      statuses,
      taxPolicy: settingsRead.tax,
      ...(order ? { taxPreview: order.taxPreview } : {}),
      topWarnings: warnings.top,
    },
    extra: extraValue,
  };
};

export const buildTemplateData = async (
  paths: PackagePath[],
  parsed: ParsedAttendeeForm,
  stored: StoredForm | null,
  opts: BuildTemplateDataOpts = {},
): Promise<AttendeeFormTemplateData> =>
  (
    await buildTemplateDataWithExtra({
      extra: knownPart(undefined),
      opts,
      parsed,
      paths,
      stored,
    })
  ).data;
