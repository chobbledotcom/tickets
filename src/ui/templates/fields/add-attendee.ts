// effects: pure
/**
 * Admin "add attendee" form. Builds on the public ticket fields (a manually
 * added booking is still a booking) but disables native autofill — the operator
 * is entering a customer's details, not their own — and appends quantity,
 * date, and (for customisable daily listings) a day-count selector.
 */

import { compact } from "#fp";
import { t } from "#i18n";
import { type Field, requireChoiceOptions } from "#shared/forms/field.ts";
import {
  getTicketFields,
  type TicketFormValues,
} from "#templates/fields/ticket.ts";
import {
  validateDate,
  wholeNumberFieldShape,
} from "#templates/fields/validators.ts";
import type { ListingFields } from "#types";

/** Typed values from the admin add-attendee form. */
export type AddAttendeeFormValues = TicketFormValues & {
  quantity: number;
  date: string;
  dayCount: string;
};

/** Quantity field for admin add-attendee form */
const addAttendeeQuantityField = (): Field => {
  const label = t("common.quantity");
  return {
    label,
    min: 1,
    name: "quantity",
    required: true,
    ...wholeNumberFieldShape(label),
  };
};

/** Date field for admin add-attendee form (daily listings only) */
const addAttendeeDateField = (): Field => ({
  label: t("common.date"),
  name: "date",
  required: true,
  type: "date",
  validate: validateDate,
});

/** Day-count select for adding an attendee to a customisable daily listing. */
const addAttendeeDayCountField = (dayCounts: number[]): Field => {
  const label = t("public.ticket.number_of_days");
  return {
    label,
    name: "dayCount",
    options: requireChoiceOptions(
      label,
      dayCounts.map((count) => ({
        label: t("public.ticket.day_option", { count }),
        value: String(count),
      })),
    ),
    required: true,
    type: "select",
  };
};

/**
 * Get admin add-attendee form fields based on listing config.
 * Includes contact fields (name + email/phone per setting), quantity, a date
 * field for daily listings, and — for customisable daily listings — a day-count
 * selector so the manually-added booking reserves the chosen span.
 */
export const getAddAttendeeFields = (
  fields: ListingFields,
  isDaily: boolean,
  dayCounts?: number[],
): Field[] => {
  // Admin enters a customer's details here, so disable native autofill: we don't
  // want the operator's browser to store or suggest other customers' PII. The
  // shared ticket fields keep their semantic autocomplete for the public form,
  // so override on copies rather than mutating the originals.
  const contactFields = getTicketFields(fields, false).map(
    (f): Field => ({ ...f, autocomplete: "off" }),
  );
  return [
    ...contactFields,
    ...compact<Field>([
      addAttendeeQuantityField(),
      isDaily ? addAttendeeDateField() : null,
      dayCounts && dayCounts.length > 0
        ? addAttendeeDayCountField(dayCounts)
        : null,
    ]),
  ];
};
