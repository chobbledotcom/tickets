// effects: pure

import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { quantityFieldName } from "#booking/tree.ts";
import type { ServicingEvent } from "#db/attendees/servicing.ts";
import {
  type CostEditResult,
  ListingNotHeldError,
  type ServiceCostReceipt,
} from "#db/attendees/servicing-rules.ts";
import { filter, map } from "#fp";
import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { bookedRangeLabel, datetimeDayLabel } from "#shared/date-labels.ts";
import type { FormParams } from "#shared/form-data.ts";
import { type Field, requireChoiceOptions } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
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

const formKind = v.picklist([
  SERVICING_FORM_KINDS.event,
  SERVICING_FORM_KINDS.cost,
  SERVICING_FORM_KINDS.correction,
]);

const QUANTITY_PREFIX = quantityFieldName();

/** Preserve malformed ids so a save can refuse the whole edit. */
export const submittedQuantities = (form: FormParams) =>
  [...form.entries()].flatMap(([field, value]) =>
    field.startsWith(QUANTITY_PREFIX)
      ? [
          {
            listingId: parsePositiveInt(field.slice(QUANTITY_PREFIX.length)),
            value,
          },
        ]
      : [],
  );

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

const draftFormKind = (form: FormParams) => {
  const parsed = v.safeParse(formKind, form.get(SERVICING_FORM_KIND_FIELD));
  if (parsed.success) return parsed.output;
  if (form.has(SERVICING_FIELDS.costRevision)) {
    return SERVICING_FORM_KINDS.correction;
  }
  if (form.has(SERVICING_FIELDS.amount)) return SERVICING_FORM_KINDS.cost;
  return form.has(SERVICING_FIELDS.name) ? SERVICING_FORM_KINDS.event : null;
};

const draftForKind =
  <T>(
    kind: (typeof SERVICING_FORM_KINDS)[keyof typeof SERVICING_FORM_KINDS],
    parse: (form: FormParams) => T,
  ) =>
  (form: FormParams | null): T | null =>
    form !== null && draftFormKind(form) === kind ? parse(form) : null;

/** Restorable event-form draft from a rejected save, or null for other forms. */
export const savedEventDraft = draftForKind(
  SERVICING_FORM_KINDS.event,
  (form): ServicingEventDraft => ({
    dayCount: optionalField(form, DAY_COUNT_FIELD),
    name: optionalField(form, SERVICING_FIELDS.name),
    quantities: new Map(
      submittedQuantities(form).flatMap(({ listingId, value }) =>
        listingId === null ? [] : [[listingId, value] as const],
      ),
    ),
    startDate: optionalField(form, START_DATE_BOX),
  }),
);

/** Restorable Money out draft from a rejected cost submission, or null otherwise. */
export const savedCostDraft = draftForKind(
  SERVICING_FORM_KINDS.cost,
  (form): ServicingCostDraft => ({
    amount: form.getString(SERVICING_FIELDS.amount),
    memo: form.getString(SERVICING_FIELDS.memo),
    targetListingId: form.getString(SERVICING_FIELDS.targetListingId),
  }),
);

/** True when a rejected event draft carried an older revision than the saved row. */
export const hasServicingRevisionConflict = (
  savedForm: FormParams | null,
  eventDraft: ServicingEventDraft | null,
  revision: string | null,
): boolean =>
  eventDraft !== null &&
  savedForm?.getString(SERVICING_REVISION_FIELD) !== revision;

/** Format the confirmation banner for a recorded or replayed service cost. */
export const formatCostConfirmation = (
  receipt: ServiceCostReceipt,
  destination: string,
  timezone: string,
): string => {
  const date = datetimeDayLabel(utcToLocalInput(receipt.occurredAt, timezone));
  if (receipt.amount === 0) {
    return t("servicing.success.cost_already_reversed", { date, destination });
  }
  return t(COST_RECEIPT_MESSAGE_KEY[receipt.kind], {
    amount: formatCurrency(receipt.amount),
    date,
    destination,
  });
};

/** Map an operator-correctable service cost refusal error to user copy. */
export const costRefusalMessage = (error: Error): string =>
  error instanceof ListingNotHeldError
    ? t("servicing.error.listing_not_held")
    : error.message;

/** Map a service cost edit or reversal outcome to flash feedback, or null for 404. */
export const costEditFeedback = (
  result: CostEditResult,
  successMessage: string,
): { readonly message: string; readonly succeeded: boolean } | null => {
  if (result.kind === "not_found") return null;
  if (result.kind === "reversed") {
    return { message: t("servicing.error.cost_reversed"), succeeded: false };
  }
  if (result.kind === "stale") {
    return {
      message: t("servicing.error.cost_changed", {
        current: formatCurrency(result.amount),
      }),
      succeeded: false,
    };
  }
  return { message: successMessage, succeeded: true };
};

/** Anchor id for one recorded cost row in `/admin/servicing/:id`. */
export const servicingCostRowId = (costId: number): string => `cost-${costId}`;

const firstBookingDate = (
  event: ServicingEvent | null,
  prefill: ServicingPrefill,
): string =>
  event?.bookings.find((booking) => booking.date)?.date ??
  event?.date ??
  prefill.startDate;

/** Resolve event detail fields so a rejected draft overrides stored defaults. */
export const eventFormFieldValues = (
  event: ServicingEvent | null,
  prefill: ServicingPrefill,
  draft: ServicingEventDraft | null,
): { dayCount: number | string; name: string; startDate: string } => {
  const storedDays =
    event?.bookings.find((booking) => booking.durationDays)?.durationDays ?? 1;
  return {
    dayCount: draft?.dayCount ?? storedDays,
    name: draft?.name ?? event?.name ?? "",
    startDate: draft?.startDate ?? firstBookingDate(event, prefill),
  };
};

/** Resolve each listing row's displayed quantity. An explicit drafted zero
 * stays separate from an absent field. */
export const eventFormQuantities = (
  listings: readonly ListingWithCount[],
  event: ServicingEvent | null,
  prefill: ReadonlyMap<number, number>,
  draft: ServicingEventDraft | null,
): Map<number, string> => {
  const stored = new Map<number, string>([
    ...listings.map((listing) => [listing.id, "0"] as const),
    ...[...prefill.entries()].map(
      ([listingId, quantity]) => [listingId, String(quantity)] as const,
    ),
    ...(event?.bookings ?? []).map(
      (booking) =>
        [
          booking.listingId,
          String(
            requireValue(booking.quantity, "Servicing booking has a quantity"),
          ),
        ] as const,
    ),
  ]);
  return draft === null ? stored : new Map([...stored, ...draft.quantities]);
};

/** Short human summary of a service event's currently saved holds. */
export const formatCurrentHoldsSummary = (
  event: Pick<ServicingEvent, "bookings">,
  listingNames: ReadonlyMap<number, string>,
): string => {
  if (event.bookings.length === 0) return t("servicing.no_places_held");
  return event.bookings
    .map((booking) => {
      const name =
        listingNames.get(booking.listingId) ?? t("servicing.deleted_listing");
      const qty = requireValue(
        booking.quantity,
        "Servicing booking has a quantity",
      );
      const hold = `${name} (${qty})`;
      if (!booking.date) return hold;
      const days = booking.durationDays ?? 1;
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
  const heldIds = new Set(event.bookings.map((booking) => booking.listingId));
  return filter((listing: ListingWithCount) => heldIds.has(listing.id))(
    listings,
  );
};

/** Money-out fields for a service event: a required destination picker when one
 * or more listings are held, plus the optional note input. */
export const costFields = (heldListings: ListingWithCount[]): Field[] => {
  const heldOptions = map((listing: ListingWithCount) => ({
    label: listing.active
      ? listing.name
      : `${listing.name} ${t("servicing.inactive")}`,
    value: String(listing.id),
  }))(heldListings);
  const destinationFields: Field[] =
    heldOptions.length === 0
      ? []
      : [
          {
            label: t("servicing.field.charge_to"),
            name: SERVICING_FIELDS.targetListingId,
            options: requireChoiceOptions(t("servicing.field.charge_to"), [
              {
                label: t("servicing.field.choose_destination"),
                value: "",
              },
              ...heldOptions,
              {
                label: t("servicing.other_business_cost"),
                value: BUSINESS_COST,
              },
            ]),
            required: true,
            type: "select",
          },
        ];
  return [
    ...destinationFields,
    {
      label: t("servicing.field.note"),
      name: SERVICING_FIELDS.memo,
      type: "text",
    },
  ];
};
