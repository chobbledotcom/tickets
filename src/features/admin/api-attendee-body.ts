// effects: pure
/**
 * The keys that the attendee writes read from a JSON body. The docs page
 * builds its field table from this list. The parse files read the body type
 * of this list. A read of a key that is not declared here is a compile
 * error.
 */

import { mapNotNullish } from "#fp";
import type { ExtraField } from "#shared/admin-api-example/field-docs.ts";
import { listOfObjects, TEXT } from "#shared/admin-api-example/value-forms.ts";

/** A key with `only` belongs to one verb. All update keys are optional. */
export const ATTENDEE_WRITE_FIELDS = {
  address: { value: TEXT },
  adjustments: {
    value: listOfObjects(["amount", "description", "taxable"]),
  },
  answers: {
    value: listOfObjects(["answerId", "freeText", "line", "questionId"]),
  },
  created: { only: "create", value: { form: "time" } },
  deleteRemovedAnswers: { only: "update", value: { form: "switch" } },
  email: { value: TEXT },
  external_id: { only: "create", value: TEXT },
  external_source_id: { only: "create", value: { form: "number" } },
  lines: {
    required: true,
    value: listOfObjects([
      "date",
      "durationDays",
      "listingId",
      "price",
      "quantity",
    ]),
  },
  name: { required: true, value: TEXT },
  notifications: { only: "create", value: { form: "switch" } },
  payments: { value: listOfObjects(["amount"]) },
  phone: { value: TEXT },
  special_instructions: { value: TEXT },
  status: { value: TEXT },
  ticketToken: { only: "create", value: TEXT },
} as const satisfies Record<string, ExtraField>;

export const ATTENDEE_CREATE_ONLY_FIELDS = mapNotNullish(
  ([key, field]: [string, ExtraField]) =>
    field.only === "create" ? key : null,
)(Object.entries(ATTENDEE_WRITE_FIELDS));

/**
 * A JSON body as the attendee parse files read it: only a declared key can
 * be read, and each key holds whatever the caller sent.
 *
 * @unread-fields dynamic-read: parseContact reads each contact field by
 *   CONTACT_INFO_KEYS key off the JSON body.
 */
export type AttendeeBody = {
  [Key in keyof typeof ATTENDEE_WRITE_FIELDS]?: unknown;
};
