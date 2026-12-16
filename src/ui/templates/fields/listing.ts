// effects: pure
/**
 * Listing create and edit forms. The field facts come from LISTING_FIELDS.
 * This module adds the form order, sections, template vocabulary, and
 * view-dependent visibility, then builds every box through record-fields.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { formatCurrency, getDecimalPlaces } from "#shared/currency.ts";
import { formatBytes } from "#shared/format-units.ts";
import { defineFieldsForm, type FormValues } from "#shared/forms/definition.ts";
import type { Field } from "#shared/forms/field.ts";
import { MAX_ATTACHMENT_SIZE, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { listingCopyContext } from "#shared/listing-templates.ts";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import { closedFieldsFor } from "#shared/records/write-access.ts";
import {
  type ClosedFields,
  type FieldSpec,
  type FormField,
  fieldOfKey,
} from "#shared/rest/field-specs.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import { moneyPattern } from "#templates/components/price-input.tsx";
import {
  type ListingCopy,
  listingCopy,
} from "#templates/fields/listing-copy.ts";
import { fieldsToBoxes } from "#templates/fields/record-fields.ts";
import {
  getSlugField,
  validateDescription,
  validateHttpsDomainUrl,
  validateNonNegativePrice,
} from "#templates/fields/validators.ts";
import type { AdminLevel } from "#types";

export interface ListingFormView {
  /** The fields this writer cannot set. The page hides their boxes. */
  closed: ClosedFields;
  /** The nouns this form uses for its unit and its buyer. */
  copy?: ListingCopy;
  nameAutofocus?: boolean;
  storage?: boolean;
}

/** A view that hides no field box, for a read of the box names. */
const openView = (): ListingFormView => ({
  closed: new Map(),
  copy: listingCopy(listingCopyContext(undefined)),
});

/** True when the page shows the box of this field. */
const shows = (view: ListingFormView, key: string): boolean =>
  !view.closed.has(key);

/** What the listing page shows to a writer of this level for this template. */
export const listingFormView = (
  adminLevel: AdminLevel,
  templateId?: string | null,
): ListingFormView & { copy: ListingCopy } => ({
  closed: closedFieldsFor(LISTING_FIELDS, adminLevel),
  copy: listingCopy(listingCopyContext(templateId)),
  storage: isStorageEnabled(),
});

type ListingKey = (typeof LISTING_FIELDS)[number]["key"];
type ListingSpecExtra = Omit<Partial<FieldSpec>, "section">;

/** Build one `fields.listing.*` catalog key. */
const listingKey = (suffix: string): string => `fields.listing.${suffix}`;

/** The label and hint catalog keys of one listing box. */
const listingCopyKeys = (copy: string) => ({
  hint: listingKey(`${copy}_hint`),
  label: listingKey(copy),
});

/** One declared listing field with its copy keys and section. */
const boxedField = <
  const Key extends ListingKey,
  const Section extends string,
  const Extra extends ListingSpecExtra = Record<never, never>,
>(
  key: Key,
  copy: string,
  section: Section,
  extra?: Extra,
) => ({
  ...fieldOfKey(LISTING_FIELDS, key),
  ...listingCopyKeys(copy),
  ...extra,
  section,
});

/** Extra options for one on/off listing toggle. */
const toggleOptions = (copy: string, extra?: ListingSpecExtra) => ({
  legendLabel: listingKey(copy),
  optionLabel: listingKey(`${copy}_label`),
  ...extra,
});

/** One on/off listing toggle with its legend, hint, and option catalog keys. */
const toggleField = <
  const Key extends ListingKey,
  const Section extends string,
>(
  key: Key,
  copy: string,
  section: Section,
  extra?: ListingSpecExtra,
) => boxedField(key, copy, section, toggleOptions(copy, extra));

/** A money box in the tickets section with currency pattern and validation. */
const moneyField = <
  const Key extends "maxPrice" | "recurringPrice" | "unitPrice",
>(
  key: Key,
  copy: "max_price" | "price",
  extra?: ListingSpecExtra,
) => ({
  ...fieldOfKey(LISTING_FIELDS, key),
  label: listingKey(copy),
  pattern: moneyPattern(),
  placeholder: listingKey(`${copy}_placeholder`),
  section: "tickets" as const,
  title: listingKey(`${copy}_title`),
  validate: validateNonNegativePrice,
  ...extra,
});

/** An optional HTTPS URL box in the advanced section. */
const urlField = <const Key extends "thankYouUrl" | "webhookUrl">(
  key: Key,
  copy: "thank_you_url" | "webhook_url",
  visible?: boolean,
) =>
  boxedField(key, copy, "advanced" as const, {
    inputType: "url" as const,
    placeholder: listingKey(`${copy}_placeholder`),
    validate: validateHttpsDomainUrl,
    ...(visible === undefined ? {} : { visible }),
  });

/** Customisable days and pay-more pricing cannot both be on. */
const payMoreOrDays = <
  const Key extends "canPayMore" | "customisableDays",
  const Section extends "customisable" | "tickets",
>(
  key: Key,
  copy: "allow_pay_more" | "customisable_days",
  other: "canPayMore" | "customisableDays",
  section: Section,
) =>
  toggleField(key, copy, section, {
    exclusive: { other, why: "error.customisable_days_with_pay_more" },
  });

/** Ticket-section whole-number boxes that carry only their declared spec and copy. */
const TICKET_COUNTS = [
  ["maxAttendees", "max_attendees"],
  ["maxQuantity", "max_quantity"],
  ["minQuantity", "min_quantity"],
] as const;

/** Daily-scheduling whole-number boxes that carry only their declared spec and copy. */
const DAILY_COUNTS = [
  ["minimumDaysBefore", "min_days_notice"],
  ["maximumDaysAfter", "max_days_ahead"],
] as const;

/** The listing fields in display order, built from LISTING_FIELDS. */
const listingFieldSpecs = (view: ListingFormView, words: ListingCopy) =>
  [
    boxedField("name", "name", "basics", {
      ...(view.nameAutofocus ? { autofocus: true as const } : {}),
      placeholder: listingKey("name_placeholder"),
    }),
    boxedField("listingType", "type", "basics"),
    {
      ...fieldOfKey(LISTING_FIELDS, "description"),
      hint: listingKey("description_hint_field"),
      hintFirst: true as const,
      hintHtml: formattingHint(),
      label: listingKey("description"),
      max: MAX_TEXTAREA_LENGTH,
      placeholder: listingKey("description_placeholder"),
      section: "basics" as const,
      validate: validateDescription,
    },
    boxedField("date", "date", "basics"),
    boxedField("location", "location", "basics", {
      placeholder: listingKey("location_placeholder"),
    }),
    ...TICKET_COUNTS.map(([key, copy]) => boxedField(key, copy, "tickets")),
    boxedField("bookableDays", "bookable_days", "daily"),
    ...DAILY_COUNTS.map(([key, copy]) => boxedField(key, copy, "daily")),
    boxedField("durationDays", "duration_days", "duration"),
    payMoreOrDays(
      "customisableDays",
      "customisable_days",
      "canPayMore",
      "customisable",
    ),
    boxedField("fields", "contact_fields", "options", {
      hintHtml: t("fields.listing.contact_fields_hint_html", words),
    }),
    moneyField("unitPrice", "price", {
      required: true,
      requiredMessageKey: "fields.validation.unit_price_required",
    }),
    payMoreOrDays(
      "canPayMore",
      "allow_pay_more",
      "customisableDays",
      "tickets",
    ),
    moneyField("recurringPrice", "price", {
      ...listingCopyKeys("recurring_price"),
      visible: shows(view, "recurringPrice"),
    }),
    boxedField("recurringInterval", "recurring_interval", "tickets", {
      visible: shows(view, "recurringInterval"),
    }),
    moneyField("maxPrice", "max_price", {
      copyParams: { amount: formatCurrency(100) },
      // 100 currency units, formatted to the currency's decimals so the default
      // is valid for a zero-decimal currency (JPY "100") as well as GBP "100.00".
      // The box draws that value, and a cleared box is refused, not read as it.
      default: (100).toFixed(getDecimalPlaces(settingsRead.currency)),
      hint: listingKey("max_price_hint"),
      required: true,
      requiredMessageKey: "fields.validation.max_price_required",
    }),
    boxedField("closesAt", "registration_closes", "tickets"),
    urlField("thankYouUrl", "thank_you_url"),
    urlField("webhookUrl", "webhook_url", shows(view, "webhookUrl")),
    toggleField("nonTransferable", "non_transferable", "options"),
    toggleField("hidden", "hidden", "options"),
    toggleField("purchaseOnly", "purchase_only", "options"),
    boxedField("bookNowText", "book_now_text", "options"),
    toggleField("bookableAlone", "bookable_alone", "options"),
    toggleField("usesLogistics", "uses_logistics", "options", {
      visible: shows(view, "usesLogistics"),
    }),
    boxedField("monthsPerUnit", "months_per_unit", "advanced", {
      max: 24,
      visible: shows(view, "monthsPerUnit"),
    }),
    boxedField("initialSiteMonths", "initial_site_months", "advanced", {
      max: 120,
      visible: shows(view, "initialSiteMonths"),
    }),
    toggleField("assignBuiltSite", "assign_built_site", "advanced", {
      visible: shows(view, "assignBuiltSite"),
    }),
  ] as const satisfies readonly FormField[];

/** Listing fields and their sections, rebuilt per request for translated copy. */
const listingFields = (view: ListingFormView = openView()) => {
  const words =
    view.copy === undefined
      ? listingCopy(listingCopyContext(undefined))
      : view.copy;
  return [
    ...fieldsToBoxes(listingFieldSpecs(view, words), words),
    {
      label: t("fields.listing.attachment", {
        size: formatBytes(MAX_ATTACHMENT_SIZE),
      }),
      name: "attachment",
      section: "basics",
      type: "file",
      visible: view.storage === true,
    },
  ] as const satisfies readonly Field[];
};

export const getListingForm = defineFieldsForm(listingFields);

const listingEditFields = (view: ListingFormView = openView()) =>
  [...listingFields(view), { ...getSlugField(), section: "advanced" }] as const;

export const getListingEditForm = defineFieldsForm(listingEditFields);

export type ListingFormValues = FormValues<ReturnType<typeof getListingForm>>;
