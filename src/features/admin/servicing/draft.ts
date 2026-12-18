// effects: pure

import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ListingBooking } from "#db/attendee-types.ts";
import {
  BlankCostReferenceError,
  type CostEditResult,
  ListingNotHeldError,
  type ServiceCostReceipt,
} from "#db/attendees/service-cost-rules.ts";
import type { ServicingEvent } from "#db/attendees/servicing.ts";
import {
  filter,
  mapBy,
  mapById,
  mapNotNullish,
  partition,
  requiredMapValue,
} from "#fp";
import { t } from "#i18n";
import { bookedRangeLabel } from "#shared/booking-date-labels.ts";
import {
  BOOKING_DAY_LIMITS,
  keepIndividualDates,
  parseBookingDays,
  resolveBookingTimings,
  type SharedDates,
} from "#shared/booking-timing.ts";
import { countsPerDate } from "#shared/capacity-rules.ts";
import { formatMinorUnits } from "#shared/currency-format.ts";
import { datetimeDayLabel } from "#shared/date-labels.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { idOptions } from "#templates/components/select-field.tsx";
import type { ListingWithCount } from "#types";

export const SERVICING_FORM_ID = "servicing-form";
export const SERVICING_COST_FORM_ID = "servicing-cost-form";
export const SERVICING_COSTS_ID = "servicing-costs";
export const SERVICING_FORM_KIND_FIELD = "servicingFormKind";
export const SERVICING_REVISION_FIELD = "servicingRevision";

export const SERVICING_FORM_KINDS = {
  correction: "correction",
  cost: "cost",
  event: "event",
} as const;

export const SERVICING_FIELDS = {
  amount: "amount",
  costIdempotencyKey: "costIdempotencyKey",
  costRevision: "costRevision",
  memo: "memo",
  name: "name",
  targetListingId: "targetListingId",
} as const;

export const SERVICING_REFUSED_STATUS = {
  conflict: 409,
  invalid: 422,
} as const;

const COST_RECEIPT_MESSAGE_KEY = {
  recorded: "servicing.success.cost_recorded",
  replayed: "servicing.success.cost_replayed",
} as const satisfies Record<ServiceCostReceipt["kind"], string>;

const formKind = v.enum(SERVICING_FORM_KINDS);

const QUANTITY_PREFIX = quantityFieldName();

/** Group by numeric id so two spellings of one field cannot disagree. */
export const submittedQuantities = (form: FormParams) => {
  const fields = [...form.entries()].filter(([name]) =>
    name.startsWith(QUANTITY_PREFIX),
  );
  return Map.groupBy(fields, ([name]) =>
    parsePositiveInt(name.slice(QUANTITY_PREFIX.length)),
  );
};

export const singleQuantity = (
  entries: readonly [string, string][],
): string | null =>
  entries.length === 1 ? itemAt(entries, 0, "Missing quantity")[1] : null;

export type ServicingPrefill = {
  quantities: Map<number, number>;
  startDate: string;
};

export type ServicingEventDraft = {
  readonly dayCount: string | null;
  readonly name: string | null;
  readonly quantities: ReadonlyMap<number, string>;
  readonly startDate: string | null;
};

export type ServicingCostDraft = {
  readonly amount: string;
  readonly memo: string;
  readonly targetListingId: string;
};

const optionalField = (form: FormParams, name: string): string | null =>
  form.has(name) ? form.getString(name) : null;

export const draftFormKind = (form: FormParams) => {
  const parsed = v.safeParse(formKind, form.get(SERVICING_FORM_KIND_FIELD));
  if (parsed.success) return parsed.output;
  if (form.has(SERVICING_FIELDS.costRevision)) {
    return SERVICING_FORM_KINDS.correction;
  }
  if (form.has(SERVICING_FIELDS.amount)) return SERVICING_FORM_KINDS.cost;
  return form.has(SERVICING_FIELDS.name) ? SERVICING_FORM_KINDS.event : null;
};

const emptyDraft = { conflict: false, cost: null, event: null } as const;

/** Only a rejected event edit can conflict with the current saved revision. */
export const restoreServicingDraft = (
  form: FormParams | null,
  revision: string | null,
): {
  conflict: boolean;
  cost: ServicingCostDraft | null;
  event: ServicingEventDraft | null;
} => {
  if (form === null) return emptyDraft;
  const kind = draftFormKind(form);
  if (kind === SERVICING_FORM_KINDS.cost) {
    return {
      ...emptyDraft,
      cost: {
        amount: form.getString(SERVICING_FIELDS.amount),
        memo: form.getString(SERVICING_FIELDS.memo),
        targetListingId: form.getString(SERVICING_FIELDS.targetListingId),
      },
    };
  }
  if (kind !== SERVICING_FORM_KINDS.event) return emptyDraft;
  return {
    conflict:
      revision !== null &&
      form.getString(SERVICING_REVISION_FIELD) !== revision,
    cost: null,
    event: {
      dayCount: optionalField(form, DAY_COUNT_FIELD),
      name: optionalField(form, SERVICING_FIELDS.name),
      quantities: new Map(
        [...submittedQuantities(form)].flatMap(([listingId, entries]) => {
          const value = singleQuantity(entries);
          return listingId === null || value === null
            ? []
            : [[listingId, value] as const];
        }),
      ),
      startDate: optionalField(form, START_DATE_BOX),
    },
  };
};

/** Format the confirmation banner for a recorded or replayed service cost. */
export const formatCostConfirmation = (
  receipt: ServiceCostReceipt,
  destination: string,
  { currency, timezone }: { currency: string; timezone: string },
): string => {
  const date = datetimeDayLabel(utcToLocalInput(receipt.occurredAt, timezone));
  if (receipt.amount === 0) {
    return t("servicing.success.cost_already_reversed", { date, destination });
  }
  return t(COST_RECEIPT_MESSAGE_KEY[receipt.kind], {
    amount: formatMinorUnits(currency)(receipt.amount),
    date,
    destination,
  });
};

/** Map an operator-correctable service cost refusal error to user copy. */
export const costRefusalMessage = (error: Error): string => {
  if (error instanceof ListingNotHeldError)
    return t("servicing.error.listing_not_held");
  if (error instanceof BlankCostReferenceError)
    return t("servicing.error.blank_cost_reference");
  return error.message;
};

/** Map a service cost edit or reversal outcome to flash feedback, or null for 404. */
export const costEditFeedback = (
  result: CostEditResult,
  successMessage: string,
  currency: string,
): { readonly message: string; readonly succeeded: boolean } | null => {
  switch (result.kind) {
    case "not_found":
      return null;
    case "reversed":
      return { message: t("servicing.error.cost_reversed"), succeeded: false };
    case "stale":
      return {
        message: t("servicing.error.cost_changed", {
          current: formatMinorUnits(currency)(result.amount),
        }),
        succeeded: false,
      };
    case "saved":
      return { message: successMessage, succeeded: true };
  }
};

/** Anchor id for one recorded cost row in `/admin/servicing/:id`. */
export const servicingCostRowId = (costId: number): string => `cost-${costId}`;

const heldListingIds = (event: ServicingEvent) =>
  new Set(event.bookings.map((booking) => booking.listingId));

/** Keep inactive listings only while held. */
export const listingsForServicingEdit = (
  allListings: ListingWithCount[],
  event?: ServicingEvent,
): ListingWithCount[] => {
  const [active, inactive] = partition(
    (listing: ListingWithCount) => listing.active,
  )(allListings);
  if (!event) return active;
  const heldIds = heldListingIds(event);
  return active.concat(inactive.filter(({ id }) => heldIds.has(id)));
};

export const invalidServiceDays = () =>
  t("servicing.preview.invalid_days", BOOKING_DAY_LIMITS);

const holdDays = (booking: ListingBooking) => booking.durationDays ?? 1;

type HoldDates = Pick<SharedDates, "dayCount" | "startDate">;

/** A former daily listing can still have dates on its stored rows. */
export const serviceTimings = (
  event: Pick<ServicingEvent, "bookings" | "listingTypes"> | null | undefined,
) => {
  const dated = event
    ? mapNotNullish((booking: ListingBooking) =>
        booking.date &&
        countsPerDate(requiredMapValue(event.listingTypes, booking.listingId))
          ? {
              dayCount: holdDays(booking),
              listingId: booking.listingId,
              startDate: booking.date,
            }
          : null,
      )(event.bookings)
    : [];
  return {
    ...resolveBookingTimings(dated),
    daily: new Map(dated.map((hold) => [hold.listingId, hold] as const)),
  };
};

/** Whether the displayed form values keep each hold's own dates. */
export const draftKeepsDates = (
  timing: SharedDates,
  fields: { readonly dayCount: string | number; readonly startDate: string },
): boolean =>
  keepIndividualDates(timing, {
    dayCount: parseBookingDays(String(fields.dayCount)),
    startDate: fields.startDate,
  });

/** Resolve event detail fields so a rejected draft overrides stored defaults. */
export const eventFormFieldValues = (
  event: ServicingEvent | null,
  prefill: ServicingPrefill,
  draft: ServicingEventDraft | null,
  timing: HoldDates,
) => ({
  dayCount: draft?.dayCount ?? timing.dayCount,
  name: draft?.name ?? event?.name ?? "",
  startDate:
    draft?.startDate ??
    (timing.startDate || (event ? (event.date ?? "") : prefill.startDate)),
});

export const holdQuantity = (booking: ListingBooking): number =>
  requireValue(booking.quantity, "Servicing booking has a quantity");

/** Resolve each listing row's displayed quantity. An explicit drafted zero
 * stays separate from an absent field. */
export const eventFormQuantities = (
  listings: readonly ListingWithCount[],
  event: ServicingEvent | null,
  prefill: ReadonlyMap<number, number>,
  draft: ServicingEventDraft | null,
): Map<number, string> => {
  const stored = event && mapBy("listingId", holdQuantity)(event.bookings);
  return mapById(
    ({ id }: ListingWithCount) =>
      draft?.quantities.get(id) ??
      String(stored?.get(id) ?? prefill.get(id) ?? 0),
  )(listings);
};

/** Short human summary of a service event's currently saved holds. */
export const formatCurrentHoldsSummary = (
  event: Pick<ServicingEvent, "bookings">,
  listingNames: ReadonlyMap<number, string>,
): string => {
  if (event.bookings.length === 0) return t("servicing.no_places_held");
  return event.bookings
    .map((booking) => {
      const name = requiredMapValue(listingNames, booking.listingId);
      const hold = `${name} (${holdQuantity(booking)})`;
      if (!booking.date) return hold;
      const days = holdDays(booking);
      return t("servicing.saved_range", {
        days,
        hold,
        range: bookedRangeLabel(booking.date, null, days),
      });
    })
    .join(", ");
};

/** Accessible name for a recorded cost row's amount input. */
export const costAmountAriaLabel = (
  destination: string,
  memo: string,
): string =>
  memo.trim() === ""
    ? t("servicing.field.amount_for_destination", { destination })
    : t("servicing.field.amount_for_note", { destination, note: memo });

/** Blank prefill used when no calendar selection query parameters are present. */
export const emptyServicingPrefill = (): ServicingPrefill => ({
  quantities: new Map(),
  startDate: "",
});

/** Subset of candidate listings currently held by a service event. */
export const heldListingsForCost = (
  listings: ListingWithCount[],
  event: ServicingEvent,
): ListingWithCount[] => {
  const heldIds = heldListingIds(event);
  return filter(({ id }: ListingWithCount) => heldIds.has(id))(listings);
};

/** Money-out fields for a service event: a required destination picker when one
 * or more listings are held, plus the optional note input. */
export const costFields = (heldListings: ListingWithCount[]): Field[] => {
  const note: Field = {
    label: t("servicing.field.note"),
    name: SERVICING_FIELDS.memo,
    type: "text",
  };
  if (heldListings.length === 0) return [note];
  const listings = idOptions(heldListings, ({ active, name }) =>
    active ? name : `${name} ${t("servicing.inactive")}`,
  );
  return [
    {
      label: t("servicing.field.charge_to"),
      name: SERVICING_FIELDS.targetListingId,
      options: [
        { label: t("servicing.field.choose_destination"), value: "" },
        ...listings,
        { label: t("servicing.other_business_cost"), value: BUSINESS_COST },
      ],
      required: true,
      type: "select",
    },
    note,
  ];
};
