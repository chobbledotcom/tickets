/** Form model for admin servicing events. */

import { BUSINESS_COST } from "#accounting/accounts.ts";
import type { ServicingEventInput } from "#db/attendees/servicing.ts";
import { t } from "#i18n";
import {
  LINE_LISTING_PREFIX,
  QTY_PREFIX,
} from "#routes/admin/attendee-form-lines.ts";
import {
  isBookedLine,
  type ParsedAttendeeForm,
  parseAttendeeForm,
  toCreateInput,
} from "#routes/admin/attendee-form-model.ts";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { DAY_COUNT_FIELD, START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { wholeNumberFieldShape } from "#templates/fields/validators.ts";
import { type ListingWithCount, MAX_DURATION_DAYS } from "#types";

export type ServicingListingForForm = Pick<
  ListingWithCount,
  "id" | "listingType" | "maxQuantity"
> &
  Partial<ListingWithCount>;

const QUANTITY_PREFIX = "quantity";

export const buildServicingFieldSchema = (): Field[] => [
  {
    autocomplete: "off",
    label: t("servicing.field.name"),
    name: "name",
    required: true,
    type: "text",
  },
  {
    label: t("servicing.field.start_date"),
    name: START_DATE_BOX,
    type: "date",
  },
  {
    hint: t("servicing.field.days_hint"),
    label: t("servicing.field.days"),
    max: MAX_DURATION_DAYS,
    min: 1,
    name: DAY_COUNT_FIELD,
    ...wholeNumberFieldShape(t("servicing.field.days")),
  },
];

/** Only the service form can supply lines. Attendee controls such as
 * noqty must not override a requested hold. */
const servicingFields = (form: FormParams): FormParams => {
  const lines = [...form.entries()].flatMap<[string, string]>(
    ([field, value], index) => {
      if (!field.startsWith(QUANTITY_PREFIX)) return [];
      const id = field.slice(QUANTITY_PREFIX.length);
      if (parsePositiveInt(id) === null) {
        throw new Error(t("servicing.error.listing_gone"));
      }
      return [
        [`${LINE_LISTING_PREFIX}${index}`, id],
        [`${QTY_PREFIX}${index}`, value],
      ];
    },
  );
  return new FormParams([
    ["name", form.getString("name")],
    [START_DATE_BOX, form.getString(START_DATE_BOX)],
    [DAY_COUNT_FIELD, form.getString(DAY_COUNT_FIELD)],
    ...lines,
  ]);
};

export const parseServicingForm = (
  form: FormParams,
  listingsById: Map<number, ServicingListingForForm>,
): ParsedAttendeeForm =>
  parseAttendeeForm(
    servicingFields(form),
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

export const normalizeServicingForSave = (
  parsed: ParsedAttendeeForm,
): ServicingEventInput => {
  // An empty set releases all holds. Reject invalid lines before the
  // attendee parser can omit them from that set.
  for (const { listing, quantity } of parsed.lines) {
    if (quantity === null) {
      throw new Error(t("servicing.error.invalid_quantity"));
    }
    if (quantity > 0 && listing === null) {
      throw new Error(t("servicing.error.listing_gone"));
    }
  }
  const hasDailyBooking = parsed.lines.some(
    (line) => isBookedLine(line) && line.listing.listingType === "daily",
  );
  if (hasDailyBooking && !isIsoDate(parsed.startDate)) {
    throw new Error(t("servicing.error.daily_start_date"));
  }
  if (parsed.startDate !== "" && !isIsoDate(parsed.startDate)) {
    throw new Error(t("servicing.error.invalid_date"));
  }
  return {
    bookings: toCreateInput(parsed).bookings.filter(
      (b) => requireValue(b.quantity, "Servicing booking has a quantity") > 0,
    ),
    date: parsed.startDate || null,
    name: parsed.name.trim(),
  };
};
