// effects: pure
/**
 * Pure schemas, constants, draft restoration, and summary formatting for admin
 * servicing forms. Keeps stashed drafts isolated per form and preserves
 * explicit zeroes, durations, and cleared dates across validation and
 * stale-save redirects.
 */

import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import type { ServicingEvent } from "#db/attendees/servicing.ts";
import { filter, map } from "#fp";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { type Field, requireChoiceOptions } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { ListingWithCount } from "#types";

export const SERVICING_FORM_ID = "servicing-form";
export const SERVICING_COST_FORM_ID = "servicing-cost-form";
export const SERVICING_COSTS_ID = "servicing-costs";
export const SERVICING_FORM_KIND_FIELD = "servicingFormKind";
export const SERVICING_REVISION_FIELD = "servicingRevision";

export const ServicingFormKindSchema = v.picklist(["event", "cost"]);
export type ServicingFormKind = v.InferOutput<typeof ServicingFormKindSchema>;

const QUANTITY_PREFIX = "quantity";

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

const draftFormKind = (form: FormParams): ServicingFormKind | null => {
  const parsed = v.safeParse(
    ServicingFormKindSchema,
    form.get(SERVICING_FORM_KIND_FIELD),
  );
  if (parsed.success) return parsed.output;
  if (form.has("amount")) return "cost";
  return form.has("name") ? "event" : null;
};

/** Restorable event-form draft from a rejected save, or null for other forms. */
export const savedEventDraft = (
  form: FormParams | null,
): ServicingEventDraft | null => {
  if (form === null || draftFormKind(form) !== "event") return null;
  const quantities = new Map(
    [...form.entries()].flatMap(([field, value]): [number, string][] => {
      if (!field.startsWith(QUANTITY_PREFIX)) return [];
      const listingId = parsePositiveInt(field.slice(QUANTITY_PREFIX.length));
      return listingId === null ? [] : [[listingId, value]];
    }),
  );
  return {
    dayCount: optionalField(form, DAY_COUNT_FIELD),
    name: optionalField(form, "name"),
    quantities,
    startDate: optionalField(form, START_DATE_BOX),
  };
};

/** Restorable Money out draft from a rejected cost submission, or null otherwise. */
export const savedCostDraft = (
  form: FormParams | null,
): ServicingCostDraft | null => {
  if (form === null || draftFormKind(form) !== "cost") return null;
  return {
    amount: form.getString("amount"),
    memo: form.getString("memo"),
    targetListingId: form.getString("targetListingId"),
  };
};

/** Anchor id for one recorded cost row in `/admin/servicing/:id`. */
export const servicingCostRowId = (costId: number): string => `cost-${costId}`;

/** Resolve event detail fields so a rejected draft overrides stored defaults. */
export const eventFormFieldValues = (
  event: ServicingEvent | null,
  prefill: ServicingPrefill,
  draft: ServicingEventDraft | null,
): { dayCount: number | string; name: string; startDate: string } => {
  const storedDate =
    event?.bookings.find((booking) => booking.date)?.date ??
    event?.date ??
    prefill.startDate;
  const storedDays =
    event?.bookings.find((booking) => booking.durationDays)?.durationDays ?? 1;
  return {
    dayCount: draft?.dayCount ?? storedDays,
    name: draft?.name ?? event?.name ?? "",
    startDate: draft?.startDate ?? storedDate,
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
      return `${name} (${qty})`;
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
            name: "targetListingId",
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
      name: "memo",
      type: "text",
    },
  ];
};
