/** Form model for admin servicing events. */

import { BUSINESS_COST } from "#accounting/accounts.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import type {
  ServicingEvent,
  ServicingEventInput,
} from "#db/attendees/servicing.ts";
import { ServicingInputError } from "#db/attendees/servicing-errors.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { identity, mapBy } from "#fp";
import { t } from "#i18n";
import {
  LINE_LISTING_PREFIX,
  QTY_PREFIX,
} from "#routes/admin/attendee-form-lines.ts";
import {
  type ParsedAttendeeForm,
  parseAttendeeForm,
  toCreateInput,
} from "#routes/admin/attendee-form-model.ts";
import { isBookedDaily } from "#routes/admin/attendee-form-validation.ts";
import {
  holdQuantity,
  invalidServiceDays,
  SERVICING_FIELDS,
  SERVICING_REVISION_FIELD,
  serviceTimings,
  singleQuantity,
  submittedQuantities,
} from "#routes/admin/servicing/draft.ts";
import {
  BOOKING_DAY_LIMITS,
  keepIndividualDates,
  parseBookingDays,
} from "#shared/booking-timing.ts";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import {
  SERVICE_DATE_ERRORS,
  serviceDateProblem,
} from "#shared/servicing-hold-preview.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { ListingWithCount } from "#types";

export type ServicingListingForForm = Pick<
  ListingWithCount,
  "id" | "listingType" | "maxQuantity"
> &
  Partial<ListingWithCount>;

export const buildServicingFieldSchema = (): Field[] => [
  {
    autocomplete: "off",
    label: t("servicing.field.name"),
    name: SERVICING_FIELDS.name,
    required: true,
    type: "text",
  },
  {
    label: t("servicing.field.start_date"),
    name: START_DATE_BOX,
    type: "date",
  },
  {
    hint: t("servicing.field.days_hint", BOOKING_DAY_LIMITS),
    label: t("servicing.field.days"),
    ...BOOKING_DAY_LIMITS,
    name: DAY_COUNT_FIELD,
    parse: parseBookingDays,
    type: "number",
    validate: (value) =>
      parseBookingDays(value) === null ? invalidServiceDays() : null,
  },
];

/** Only the service form can supply lines. Attendee controls such as
 * noqty must not override a requested hold. */
const servicingFields = (
  form: FormParams,
  listings: ReadonlyMap<number, ServicingListingForForm>,
  event?: ServicingEvent,
): FormParams => {
  const quantities = submittedQuantities(form);
  // A stale form can predate a new hold. Let the revision check report that conflict.
  const incomplete =
    event?.bookings.some(
      ({ listingId }) => listings.has(listingId) && !quantities.has(listingId),
    ) &&
    form.getString(SERVICING_REVISION_FIELD) === servicingStateRevision(event);
  if (incomplete) {
    throw new ServicingInputError(t("servicing.error.quantity_fields"));
  }
  const lines = [...quantities].flatMap<[string, string]>(
    ([listingId, entries], index) => {
      const value = singleQuantity(entries);
      if (listingId === null) {
        throw new ServicingInputError(t("servicing.error.listing_gone"));
      }
      if (value === null) {
        throw new ServicingInputError(t("servicing.error.quantity_fields"));
      }
      return [
        [`${LINE_LISTING_PREFIX}${index}`, String(listingId)],
        [`${QTY_PREFIX}${index}`, value],
      ];
    },
  );
  return new FormParams([
    [SERVICING_FIELDS.name, form.getString(SERVICING_FIELDS.name)],
    [START_DATE_BOX, form.getString(START_DATE_BOX)],
    [DAY_COUNT_FIELD, form.getString(DAY_COUNT_FIELD)],
    ...lines,
  ]);
};

export const parseServicingForm = (
  form: FormParams,
  listingsById: Map<number, ServicingListingForForm>,
  event?: ServicingEvent,
): ParsedAttendeeForm =>
  parseAttendeeForm(
    servicingFields(form, listingsById, event),
    listingsById as Map<number, ListingWithCount>,
  );

/** Parsed value of the `targetListingId` field on the Money out form. */
export type CostTargetChoice =
  | { kind: "business" }
  | { kind: "listing"; listingId: number };

/** Parse the Money out target field. Accepts `business_cost` or a positive
 * listing id. Rejects blank and malformed values. */
export const parseCostTarget = (raw: string): CostTargetChoice | null => {
  if (raw === BUSINESS_COST) return { kind: "business" };
  const listingId = parsePositiveInt(raw);
  return listingId === null ? null : { kind: "listing", listingId };
};

const lineValidationError = ({
  listing,
  quantity,
}: ParsedAttendeeForm["lines"][number]): string | null => {
  if (quantity === null) return t("servicing.error.invalid_quantity");
  if (quantity > 0 && listing === null) {
    return t("servicing.error.listing_gone");
  }
  return null;
};

const serviceBookings = (
  parsed: ParsedAttendeeForm,
  event?: ServicingEvent,
) => {
  const bookings = toCreateInput(parsed).bookings.filter(
    (b) => holdQuantity(b) > 0,
  );
  if (!event || !keepIndividualDates(serviceTimings(event), parsed))
    return bookings;
  const saved = mapBy("listingId", identity<ListingBooking>)(event.bookings);
  return bookings.map((booking) => {
    const stored = saved.get(booking.listingId);
    return stored?.date && booking.date
      ? { ...stored, quantity: holdQuantity(booking) }
      : booking;
  });
};

export const normalizeServicingForSave = (
  parsed: ParsedAttendeeForm,
  dateSubmitted = true,
  event?: ServicingEvent,
): ServicingEventInput => {
  // An empty set releases all holds. Reject invalid lines before the
  // attendee parser can omit them from that set.
  for (const line of parsed.lines) {
    const error = lineValidationError(line);
    if (error !== null) throw new ServicingInputError(error);
  }
  const daily = parsed.lines.some(isBookedDaily);
  const problem = serviceDateProblem(parsed.startDate, daily);
  if (problem !== null) {
    throw new ServicingInputError(t(SERVICE_DATE_ERRORS[problem]));
  }
  return {
    bookings: serviceBookings(parsed, event),
    ...(dateSubmitted ? { date: parsed.startDate || null } : {}),
    name: parsed.name.trim(),
  };
};
