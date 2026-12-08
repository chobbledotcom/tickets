// effects: pure
/**
 * Ticket (public booking) and contact form fields.
 *
 * Tickets always have a name. The rest of the contact fields are driven by a
 * listing's `fields` setting (a comma-separated list of contact field names).
 * When a paid listing uses Square, email is forced on because Square requires
 * an email per checkout — `withRequiredEmail` upgrades the parsed list.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { CONTACT_INFO_FIELDS, contactInfoFrom } from "#shared/contact-info.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { validateForm } from "#shared/forms/validation.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  parseListingFields,
  withRequiredEmail,
} from "#shared/listing-fields.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { renderAddressLookupPanel } from "#templates/components/address-lookup.tsx";
import {
  CONTACT_TEXTAREA_LIMIT,
  PHONE_FIELD_LENGTH,
  validateAddress,
  validateEmail,
  validateName,
  validatePhone,
  validateSpecialInstructions,
} from "#templates/fields/validators.ts";
import type { ContactField, ContactInfo, ListingFields } from "#types";

/** Typed values from the public ticket form (field presence varies by listing config).
 *
 * @unread-fields dynamic-read: extractContact reads each contact value by the
 * form name that CONTACT_INFO_FIELDS gives it. */
export type TicketFormValues = {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  specialInstructions: string | null;
};

/** Re-exported for callers that build ticket values then derive contact info. */
export type { ContactInfo };

/**
 * HTML `pattern` attribute for the phone input. Browsers compile `pattern` with
 * the RegExp `v` flag, under which an unescaped `(` `)` inside a character class
 * is a syntax error — so the parens are escaped. Shared between the ticket
 * phone field and the admin attendee form so the two cannot drift.
 */
export const PHONE_INPUT_PATTERN = "[+\\d][\\d\\s\\-\\(\\)]{5,}";

/**
 * HTML `pattern` attribute for the subdomain input (a DNS label). Escaped for
 * the same `v`-flag reason (a literal `-` in a character class must be escaped).
 */
export const SUBDOMAIN_INPUT_PATTERN = "[a-z0-9]([a-z0-9\\-]{0,61}[a-z0-9])?";

type TicketFieldKey = "name" | ContactField;

/** Static shape of each ticket field. Localized labels resolve at render time. */
type TicketFieldSpec = {
  autocomplete?: string;
  maxlength: number;
  name: string;
  pattern?: string;
  titleKey?: string;
  type: "email" | "text" | "textarea";
  validate: NonNullable<Field["validate"]>;
};

const TICKET_FIELD_SPECS: Record<TicketFieldKey, TicketFieldSpec> = {
  address: {
    autocomplete: "street-address",
    maxlength: CONTACT_TEXTAREA_LIMIT,
    name: "address",
    type: "textarea",
    validate: validateAddress,
  },
  email: {
    autocomplete: "email",
    maxlength: MAX_INPUT_LENGTH,
    name: "email",
    type: "email",
    validate: validateEmail,
  },
  name: {
    autocomplete: "name",
    maxlength: MAX_INPUT_LENGTH,
    name: "name",
    type: "text",
    validate: validateName,
  },
  phone: {
    autocomplete: "tel",
    maxlength: PHONE_FIELD_LENGTH,
    name: "phone",
    pattern: PHONE_INPUT_PATTERN,
    titleKey: "fields.ticket.phone_title",
    type: "text",
    validate: validatePhone,
  },
  special_instructions: {
    maxlength: CONTACT_TEXTAREA_LIMIT,
    name: "specialInstructions",
    type: "textarea",
    validate: validateSpecialInstructions,
  },
};

const buildTicketField = (key: TicketFieldKey): Field => {
  const { titleKey, ...rest } = TICKET_FIELD_SPECS[key];
  const base: Field = {
    ...rest,
    label: t(`fields.ticket.${key}`),
    required: true,
    ...(titleKey ? { title: t(titleKey) } : {}),
  };
  return base;
};

/** Stubbable API for testing */
export const fieldsApi = { getSettingCached: settingsRead.getCachedRaw };

/**
 * Give the address field its postcode search panel when a lookup provider is
 * configured (no provider ⇒ the plain textarea, unchanged).
 */
const withAddressLookup = (field: Field): Field => {
  const panel = renderAddressLookupPanel();
  return panel ? { ...field, beforeHtml: panel } : field;
};

/** Resolve one contact field, attaching the address search panel. */
const resolveContactField = (name: ContactField): Field => {
  const field = buildTicketField(name);
  return name === "address" ? withAddressLookup(field) : field;
};

/**
 * Get ticket form fields based on listing fields setting.
 * Always includes name. Adds contact fields based on the comma-separated setting.
 * When isPaid is true and Square is the active provider, email is always included
 * because Square requires an email address for checkout.
 * The address field carries the postcode search panel (always editable) when a
 * lookup provider is configured.
 */
export const getTicketFields = (
  fields: ListingFields,
  isPaid: boolean,
): Field[] => {
  const effective =
    isPaid &&
    fieldsApi.getSettingCached(CONFIG_KEYS.PAYMENT_PROVIDER) === "square"
      ? withRequiredEmail(fields)
      : fields;
  const parsed = parseListingFields(effective);
  return [buildTicketField("name"), ...parsed.map(resolveContactField)];
};

/** Validate ticket fields, mapping validation failure to a response via onError */
export const tryValidateTicketFields = (
  form: FormParams,
  fieldsSetting: ListingFields,
  onError: (message: string) => Response,
  isPaid: boolean,
): TicketFormValues | Response => {
  const result = validateForm<TicketFormValues>(
    form,
    getTicketFields(fieldsSetting, isPaid),
  );
  return result.valid ? result.values : onError(result.error);
};

/** Extract contact details from validated ticket form values */
export const extractContact = (values: TicketFormValues): ContactInfo =>
  contactInfoFrom((key) => values[CONTACT_INFO_FIELDS[key].form] ?? "");
