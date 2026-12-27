// effects: pure
import { BookingReviewSchema } from "#db/attendees/booking-review.ts";
import {
  type ParsedBookingSlot,
  parseBookingSlotKey,
} from "#db/attendees/booking-slot.ts";
import type { AttendeeFormLine } from "#features/admin/attendee-form-model.ts";
import { mapNotNullish, uniqueBy } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/* jscpd:ignore-start -- static data, not code */
/** Per-line hidden field carrying the line's listing id: `lineListing<i>`.
 * The presence of this field defines a line. `<i>` is the line's position in
 * the rendered editor, shared by every other per-line field. */
export const LINE_LISTING_PREFIX = "lineListing";
/** Per-line quantity field: `qty<i>`. */
export const QTY_PREFIX = "qty";
/** Per-line "no quantity" checkbox: `noqty<i>`. */
export const NO_QUANTITY_PREFIX = "noqty";
/** Per-line hidden field carrying an existing booking row's stable key. */
export const LINE_KEY_PREFIX = "lineKey";
export const LINE_EXPECTED_ID_PREFIX = "lineExpectedId";
export const LINE_EXPECTED_START_PREFIX = "lineExpectedStart";
/** Per-line hidden field carrying the reviewed quantity of an existing row. */
export const LINE_EXPECTED_QTY_PREFIX = "lineExpectedQty";
/** Per-line hidden field carrying the reviewed end timestamp of an existing row. */
export const LINE_EXPECTED_END_PREFIX = "lineExpectedEnd";
/** Per-line hidden field carrying the package path selected for a blank line. */
export const LINE_PACKAGE_PREFIX = "linePackage";
/** Per-line agreed-price field: `price<i>`. Blank means the package path's or
 *  the listing's own price applies. The edit form renders no price inputs. */
export const PRICE_PREFIX = "price";
/* jscpd:ignore-end */

/** The packages each listing can book through, with each path's per-unit price
 * override. A null price means the listing's own price applies. */
export type PackagePricesByListingId = ReadonlyMap<
  number,
  ReadonlyMap<number, number | null>
>;

type SubmittedLine = { index: number; listingId: number };

type LineResolver = (
  id: number,
  key: string,
) => Pick<AttendeeFormLine, "listing" | "existingBooking">;

/** The package a blank line books through. Invalid or stale choices use the
 * listing's own standalone row instead of storing a missing package. */
const resolveNewLinePackage = (
  raw: string,
  listingId: number,
  packagesByListingId: PackagePricesByListingId,
): number => {
  const groupId = parsePositiveInt(raw);
  return groupId !== null &&
    packagesByListingId.get(listingId)?.has(groupId) === true
    ? groupId
    : 0;
};

/** Find valid line indexes and listing ids in document order. The first field
 * for an index owns it, even when that field carries an invalid listing id. */
const submittedLines = (form: FormParams): SubmittedLine[] => {
  const indexed = mapNotNullish(
    ([field, raw]: [string, string]): { index: number; raw: string } | null => {
      if (!field.startsWith(LINE_LISTING_PREFIX)) return null;
      // Line indexes start at 0, so this must accept zero (unlike listing ids).
      const index = parseNonNegativeInt(
        field.slice(LINE_LISTING_PREFIX.length),
      );
      return index === null ? null : { index, raw };
    },
  )(form.entries());
  return mapNotNullish(
    ({ index, raw }: { index: number; raw: string }): SubmittedLine | null => {
      const listingId = parsePositiveInt(raw);
      return listingId === null ? null : { index, listingId };
    },
  )(uniqueBy((entry: { index: number; raw: string }) => entry.index)(indexed));
};

const submittedReview = (
  form: FormParams,
  indexes: ReadonlySet<string>,
  index: number,
  key: string,
  listingId: number,
  parsedSlot: ParsedBookingSlot | null,
) => {
  if (key === "") return indexes.has(String(index)) ? null : undefined;
  if (indexes.size === 0) return;
  if (parsedSlot === null || parsedSlot.listingId !== listingId) return null;
  const parsed = parseOrNull(BookingReviewSchema, {
    endAt: form.get(`${LINE_EXPECTED_END_PREFIX}${index}`),
    id: form.get(`${LINE_EXPECTED_ID_PREFIX}${index}`),
    quantity: form.get(`${LINE_EXPECTED_QTY_PREFIX}${index}`),
    startAt: form.get(`${LINE_EXPECTED_START_PREFIX}${index}`),
  });
  return parsed !== null && parsed.startAt === parsedSlot.startAt
    ? parsed
    : null;
};

const resolveLinePath = (
  form: FormParams,
  index: number,
  listingId: number,
  key: string,
  parsedSlot: ParsedBookingSlot | null,
  existing: AttendeeFormLine["existingBooking"],
  packagesByListingId: PackagePricesByListingId,
): { packageGroupId: number; parentListingId: number } => {
  if (existing !== null) {
    return {
      packageGroupId: existing.package_group_id,
      parentListingId: existing.parent_listing_id,
    };
  }
  if (key === "") {
    return {
      packageGroupId: resolveNewLinePackage(
        form.getString(`${LINE_PACKAGE_PREFIX}${index}`),
        listingId,
        packagesByListingId,
      ),
      parentListingId: 0,
    };
  }
  if (parsedSlot !== null && parsedSlot.listingId === listingId) {
    return {
      packageGroupId: parsedSlot.packageGroupId,
      parentListingId: parsedSlot.parentListingId,
    };
  }
  return { packageGroupId: 0, parentListingId: 0 };
};

/** Resolve one submitted line and read the rest of its indexed fields. */
const parseLine = (
  form: FormParams,
  reviewIndexes: ReadonlySet<string>,
  { index, listingId }: SubmittedLine,
  resolve: LineResolver,
  packagesByListingId: PackagePricesByListingId,
): AttendeeFormLine => {
  const key = form.getString(`${LINE_KEY_PREFIX}${index}`);
  const parsedSlot = key === "" ? null : parseBookingSlotKey(key);
  const resolved = resolve(listingId, key);
  const noQuantity = form.getString(`${NO_QUANTITY_PREFIX}${index}`) !== "";
  const { packageGroupId, parentListingId } = resolveLinePath(
    form,
    index,
    listingId,
    key,
    parsedSlot,
    resolved.existingBooking,
    packagesByListingId,
  );
  return {
    fault: null,
    key,
    listingId,
    noQuantity,
    packageGroupId,
    packagePrice:
      packageGroupId > 0
        ? (packagesByListingId.get(listingId)?.get(packageGroupId) ?? null)
        : null,
    parentListingId,
    priceRaw: form.getString(`${PRICE_PREFIX}${index}`),
    quantity: noQuantity
      ? 0
      : parseNonNegativeInt(form.getString(`${QTY_PREFIX}${index}`)),
    reviewed: submittedReview(
      form,
      reviewIndexes,
      index,
      key,
      listingId,
      parsedSlot,
    ),
    ...resolved,
  };
};

/** One editor line per `lineListing<i>` field in document order, de-duplicated
 * by index. Saved rows keep their stored path, or recover it from the slot key
 * if moved or removed. Blank lines use their validated package path. A checked
 * `noqty<i>` forces quantity to zero. */
export const parseLines = (
  form: FormParams,
  resolve: LineResolver,
  packagesByListingId: PackagePricesByListingId,
): AttendeeFormLine[] => {
  // A direct post has no review fields. Never downgrade a partial review.
  const reviewIndexes = new Set(
    mapNotNullish(
      (name: string) => /^lineExpected[A-Za-z]+(\d+)$/.exec(name)?.[1],
    )(form.keys()),
  );
  return submittedLines(form).map((line) =>
    parseLine(form, reviewIndexes, line, resolve, packagesByListingId),
  );
};
