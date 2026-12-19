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

/** Parsed servicing draft shared by the HTML form and the JSON API. */
export type ServicingDraftInput = {
  readonly dayCount: number | null;
  readonly hasDate: boolean;
  readonly holds: readonly {
    readonly listingId: number;
    readonly quantity: number;
  }[];
  readonly name: string;
  readonly revision: string;
  readonly startDate: string;
};

/** Whether a current-revision edit omitted at least one held listing. A stale
 *  revision is left alone so the DB write reports the revision conflict first. */
const isIncompleteEdit = (
  present: { has: (listingId: number) => boolean },
  revision: string,
  event: ServicingEvent | undefined,
): boolean =>
  Boolean(
    event?.bookings.some(({ listingId }) => !present.has(listingId)) &&
      revision === servicingStateRevision(event),
  );

type ServicingParser<Input> = (
  input: Input,
  listings: ReadonlyMap<number, ListingType>,
  event?: ServicingEvent,
) => ServicingEventInput;

/** Validate a typed servicing draft against live listings and any stored event.
 *  Detects duplicate holds, incomplete edits on the current revision (leaving
 *  stale revisions to the DB revision check), unknown listings, and missing
 *  daily dates. */
export const validateServicingDraft: ServicingParser<ServicingDraftInput> = (
  draft,
  listings,
  event,
) => {
  const presentIds = new Set(draft.holds.map(({ listingId }) => listingId));
  if (
    isIncompleteEdit(presentIds, draft.revision, event) ||
    presentIds.size !== draft.holds.length
  ) {
    throw new ServicingInputError(t("servicing.error.quantity_fields"));
  }
  const saved = serviceTimings(event);
  const dayCount = draft.dayCount ?? saved.dayCount;
  const shared = { dayCount, startDate: draft.startDate };
  const keep = keepIndividualDates(saved, shared);
  const bookings = mapNotNullish(
    ({
      listingId,
      quantity,
    }: ServicingDraftInput["holds"][number]): ListingBooking | null => {
      if (quantity === 0) return null;
      const listing =
        event?.listingTypes.get(listingId) ?? listings.get(listingId);
      if (!listing) {
        throw new ServicingInputError(t("servicing.error.listing_gone"));
      }
      if (!countsPerDate(listing)) return { date: null, listingId, quantity };
      const timing = keep ? (saved.daily.get(listingId) ?? shared) : shared;
      return {
        date: timing.startDate,
        durationDays: timing.dayCount,
        listingId,
        quantity,
      };
    },
  )(draft.holds);
  const problem = serviceDateProblem(
    draft.startDate,
    bookings.some(({ date }) => date !== null),
  );
  if (problem !== null) {
    throw new ServicingInputError(t(SERVICE_DATE_ERRORS[problem]));
  }
  return {
    bookings,
    ...(draft.hasDate ? { date: draft.startDate || null } : {}),
    name: draft.name,
  };
};

const readServicingForm = (form: FormParams): ServicingDraftInput => {
  const checked = servicingDetailsForm().validate(form);
  if (!checked.valid) throw new ServicingInputError(checked.error);
  const quantities = submittedQuantities(form);
  const holds = [...quantities].map(([listingId, entries]) => {
    if (listingId === null) {
      throw new ServicingInputError(t("servicing.error.listing_gone"));
    }
    return { listingId, quantity: quantityOf(entries) };
  });
  return {
    dayCount: form.has(DAY_COUNT_FIELD)
      ? requireValue(checked.values.dayCount, "Validated day count")
      : null,
    hasDate: form.has(START_DATE_BOX),
    holds,
    name: checked.values.name,
    revision: form.getString(SERVICING_REVISION_FIELD),
    startDate: checked.values.startDate,
  };
};

/** The service form has one quantity per listing and no customer fields. */
export const parseServicingForm: ServicingParser<FormParams> = (
  form,
  listings,
  event,
) => validateServicingDraft(readServicingForm(form), listings, event);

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
