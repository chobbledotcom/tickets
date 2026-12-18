// effects: pure

import { BUSINESS_COST } from "#accounting/accounts.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import type {
  ServicingEvent,
  ServicingEventInput,
} from "#db/attendees/servicing.ts";
import { ServicingInputError } from "#db/attendees/servicing-errors.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import {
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
import { countsPerDate } from "#shared/capacity-rules.ts";
import type { FormParams } from "#shared/form-data.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import type { Field } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  SERVICE_DATE_ERRORS,
  serviceDateProblem,
} from "#shared/servicing-hold-preview.ts";
import {
  parseNonNegativeInt,
  parsePositiveInt,
} from "#shared/validation/number.ts";
import type { ListingType } from "#types";

export const servicingDetailsForm = defineFieldsForm(
  () =>
    [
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
        invalidMessage: invalidServiceDays(),
        name: DAY_COUNT_FIELD,
        parse: parseBookingDays,
        type: "number",
      },
    ] as const satisfies readonly Field[],
);

const quantityOf = (entries: readonly [string, string][]): number => {
  const raw = singleQuantity(entries);
  if (raw === null) {
    throw new ServicingInputError(t("servicing.error.quantity_fields"));
  }
  const quantity = parseNonNegativeInt(raw);
  if (quantity === null) {
    throw new ServicingInputError(t("servicing.error.invalid_quantity"));
  }
  return quantity;
};

/** The service form has one quantity per listing and no customer fields. */
export const parseServicingForm = (
  form: FormParams,
  listings: ReadonlyMap<number, ListingType>,
  event?: ServicingEvent,
): ServicingEventInput => {
  const checked = servicingDetailsForm().validate(form);
  if (!checked.valid) throw new ServicingInputError(checked.error);
  const quantities = submittedQuantities(form);
  // A stale form can predate a new hold. Report the revision conflict first.
  const incomplete =
    event?.bookings.some(({ listingId }) => !quantities.has(listingId)) &&
    form.getString(SERVICING_REVISION_FIELD) === servicingStateRevision(event);
  if (incomplete) {
    throw new ServicingInputError(t("servicing.error.quantity_fields"));
  }
  const { name, startDate } = checked.values;
  const saved = serviceTimings(event);
  const dayCount = form.has(DAY_COUNT_FIELD)
    ? requireValue(checked.values.dayCount, "Validated day count")
    : saved.dayCount;
  const shared = { dayCount, startDate };
  const keep = keepIndividualDates(saved, shared);
  const bookings = mapNotNullish(
    ([listingId, entries]: [
      number | null,
      [string, string][],
    ]): ListingBooking | null => {
      if (listingId === null) {
        throw new ServicingInputError(t("servicing.error.listing_gone"));
      }
      const quantity = quantityOf(entries);
      if (quantity === 0) return null;
      const listing =
        event?.listingTypes.get(listingId) ?? listings.get(listingId);
      if (!listing)
        throw new ServicingInputError(t("servicing.error.listing_gone"));
      if (!countsPerDate(listing)) return { date: null, listingId, quantity };
      const timing = keep ? (saved.daily.get(listingId) ?? shared) : shared;
      return {
        date: timing.startDate,
        durationDays: timing.dayCount,
        listingId,
        quantity,
      };
    },
  )(quantities);
  const problem = serviceDateProblem(
    startDate,
    bookings.some(({ date }) => date !== null),
  );
  if (problem !== null)
    throw new ServicingInputError(t(SERVICE_DATE_ERRORS[problem]));
  return {
    bookings,
    ...(form.has(START_DATE_BOX) ? { date: startDate || null } : {}),
    name,
  };
};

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
