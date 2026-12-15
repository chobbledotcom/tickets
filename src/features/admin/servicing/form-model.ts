/** Form model for admin servicing events. */

import { BUSINESS_COST } from "#accounting/accounts.ts";
import type { ServicingEventInput } from "#db/attendees/servicing.ts";
import { t } from "#i18n";
import {
  LINE_LISTING_PREFIX,
  QTY_PREFIX,
} from "#routes/admin/attendee-form-lines.ts";
import {
  DAY_COUNT_FIELD,
  isBookedLine,
  type ParsedAttendeeForm,
  parseAttendeeForm,
  toCreateInput,
} from "#routes/admin/attendee-form-model.ts";
import { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { START_DATE_BOX } from "#shared/order-select.ts";
import { requireValue } from "#shared/required-value.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { wholeNumberFieldShape } from "#templates/fields/validators.ts";
import type { ListingWithCount } from "#types";

export type ServicingListingForForm = Pick<
  ListingWithCount,
  "id" | "listingType" | "maxQuantity"
> &
  Partial<ListingWithCount>;

const QUANTITY_ALIAS = /^quantity(\d+)$/;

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
    label: t("servicing.field.days"),
    min: 1,
    name: DAY_COUNT_FIELD,
    ...wholeNumberFieldShape(t("servicing.field.days")),
  },
];

/**
 * The browser quantity guard reads `quantity<id>`, while the shared attendee
 * parser reads indexed booking lines. Convert the first shape into the second
 * so servicing and attendee forms keep one booking parser.
 */
const withQuantityAliases = (form: FormParams): FormParams => {
  const aliases = [...form.entries()].flatMap(([field, value]) => {
    const id = QUANTITY_ALIAS.exec(field)?.[1];
    return id === undefined ? [] : [{ id, value }];
  });
  const aliasEntries: [string, string][] = aliases.flatMap(
    ({ id, value }, index) => [
      [`${LINE_LISTING_PREFIX}${index}`, id],
      [`${QTY_PREFIX}${index}`, value],
    ],
  );
  return new FormParams([...form.entries(), ...aliasEntries]);
};

export const parseServicingForm = (
  form: FormParams,
  listingsById: Map<number, ServicingListingForForm>,
): ParsedAttendeeForm =>
  parseAttendeeForm(
    withQuantityAliases(form),
    listingsById as Map<number, ListingWithCount>,
  );

/** Parsed value of the `targetListingId` field on the Money out form. */
export type CostTargetChoice =
  | { kind: "business" }
  | { kind: "listing"; listingId: number };

/** Parse the Money out target field. Accepts `business_cost` or a positive
 * listing id; rejects blank and malformed values. */
export const parseCostTarget = (raw: string): CostTargetChoice | null => {
  if (raw === BUSINESS_COST) return { kind: "business" };
  const listingId = parsePositiveInt(raw);
  return listingId === null ? null : { kind: "listing", listingId };
};

export const normalizeServicingForSave = (
  parsed: ParsedAttendeeForm,
): ServicingEventInput => {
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
