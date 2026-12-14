// effects: pure
/**
 * The attendee contact fields as one table. The PII blob, the merge page, and
 * every copy of contact details from one record to another read it. The rule
 * that checks each value is in `#templates/fields/validators.ts`, because the
 * validators reach the database through the message catalog.
 */

import { mapValues } from "@std/collections/map-values";
import { constant } from "#shared/fp-bind.ts";
import { CONTACT_FIELDS, type ContactInfo } from "#types";

/** One contact field: its short key in the PII blob JSON, its form input
 *  name, and its label on the merge page. A multiline field holds a text
 *  area. */
type ContactInfoField = {
  blob: string;
  form: string;
  label: string;
  multiline: boolean;
};

export type ContactInfoKey = keyof ContactInfo;

/* jscpd:ignore-start -- static data, not code */
export const CONTACT_INFO_FIELDS = {
  address: { blob: "a", form: "address", label: "Address", multiline: true },
  email: { blob: "e", form: "email", label: "Email", multiline: false },
  name: { blob: "n", form: "name", label: "Name", multiline: false },
  phone: { blob: "p", form: "phone", label: "Phone", multiline: false },
  special_instructions: {
    blob: "s",
    form: "specialInstructions",
    label: "Special Instructions",
    multiline: true,
  },
} as const satisfies Record<ContactInfoKey, ContactInfoField>;
/* jscpd:ignore-end */

/** The contact fields in the order a person reads them: the name, then each
 *  field a listing can ask for. */
export const CONTACT_INFO_KEYS = ["name", ...CONTACT_FIELDS] as const;

/** Contact details with each value read by its field key. */
export const contactInfoFrom = (
  read: (key: ContactInfoKey) => string,
): ContactInfo => mapValues(CONTACT_INFO_FIELDS, (_field, key) => read(key));

/** Only the contact details of a larger record. */
export const pickContactInfo = (record: ContactInfo): ContactInfo =>
  contactInfoFrom((key) => record[key]);

/** Contact details with every value blank. */
export const BLANK_CONTACT_INFO: ContactInfo = contactInfoFrom(constant(""));
