// effects: pure
import { settingsRead } from "#db/settings/read.ts";
import { range } from "#fp";
import { t } from "#i18n";
import { toMajorUnits } from "#shared/currency.ts";
import type { FormParams } from "#shared/form-data.ts";
import { datetimePartNames } from "#shared/forms/datetime-parts.ts";
import {
  booleanToCheckbox,
  entityToFieldValues,
  type FieldValues,
} from "#shared/forms/values.ts";
import {
  type ListingDefaultField,
  type ListingDefaultKind,
  type ListingDefaults,
  listingDefaultFormClasses,
  setListingDefaultFields,
} from "#shared/listing-defaults.ts";
import type { ListingTemplate } from "#shared/listing-templates.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { moneyPattern } from "#templates/components/price-input.tsx";
import { getListingForm } from "#templates/fields/listing.ts";
import {
  clampDurationDays,
  type ListingWithCount,
  MAX_DURATION_DAYS,
} from "#types";
import { formatBookableDays } from "./helpers.ts";

const formatDatetimeLocal = (iso: string | null): string | null =>
  iso ? utcToLocalInput(iso, settingsRead.timezone) : null;

const dayPriceRowCount = (values: FieldValues): number => {
  const duration = parsePositiveInt(String(values.durationDays ?? ""));
  if (duration !== null) return clampDurationDays(duration);

  // A blank or invalid duration must not erase the prices that came with it.
  return Object.keys(values).reduce((max, key) => {
    const day = Number(/^dayPrice(\d+)$/.exec(key)?.[1]);
    return day > max && day <= MAX_DURATION_DAYS ? day : max;
  }, 1);
};

export const renderDayPricesFieldset = (values: FieldValues): string => {
  const max = dayPriceRowCount(values);
  const pattern = moneyPattern();
  const placeholder = t("listings_table.day_price_placeholder");
  const title = t("listings_table.day_price_input_title");
  return String(
    <fieldset data-day-prices id="day-prices">
      <legend>{t("listings_table.day_prices_legend")}</legend>
      <p>
        <small>{t("listings_table.day_prices_help")}</small>
      </p>
      {range(1, max + 1).map((n) => {
        const name = `dayPrice${n}`;
        return (
          <label>
            {t("listings_table.day_price_row_label", { n })}
            <input
              inputmode="decimal"
              name={name}
              pattern={pattern}
              placeholder={placeholder}
              title={title}
              type="text"
              value={values[name] ?? ""}
            />
          </label>
        );
      })}
    </fieldset>,
  );
};

const listingFieldFormatters: Partial<
  Record<keyof ListingWithCount, (e: ListingWithCount) => string | null>
> = {
  bookableDays: (e) => formatBookableDays(e.bookableDays),
  closesAt: (e) => formatDatetimeLocal(e.closesAt),
  date: (e) => (e.date ? formatDatetimeLocal(e.date) : null),
  initialSiteMonths: (e) =>
    e.initialSiteMonths ? String(e.initialSiteMonths) : "",
  maxPrice: (e) => toMajorUnits(e.maxPrice),
  monthsPerUnit: (e) => (e.monthsPerUnit ? String(e.monthsPerUnit) : ""),
  recurringPrice: (e) =>
    e.recurringPrice > 0 ? toMajorUnits(e.recurringPrice) : "",
  unitPrice: (e) => toMajorUnits(e.unitPrice),
};

// Keep each half of a draft, even when the other half is blank.
const draftDatetime = (form: FormParams, name: string): string => {
  const parts = datetimePartNames(name);
  return `${form.getString(parts.date)}T${form.getString(parts.time)}`;
};

export const listingToFieldValues = (
  listing: ListingWithCount,
  submitted?: FormParams,
): FieldValues => {
  if (submitted) {
    return {
      ...submitted.toRenderValues(),
      closesAt: draftDatetime(submitted, "closesAt"),
      date: draftDatetime(submitted, "date"),
    };
  }
  return entityToFieldValues(
    listing,
    getListingForm().fields,
    listingFieldFormatters,
    {
      ...Object.fromEntries(
        Object.entries(listing.dayPrices).map(([day, price]) => [
          `dayPrice${day}`,
          toMajorUnits(price),
        ]),
      ),
      slug: listing.slug,
    },
  );
};

const KIND_FORMATTERS: Record<
  ListingDefaultKind,
  (value: ListingDefaults[keyof ListingDefaults]) => string
> = {
  bool: (value) => booleanToCheckbox(value as boolean),
  days: (value) => formatBookableDays(value as string[]),
  number: (value) => String(value),
  url: (value) => String(value),
};

const defaultFieldValue = (
  field: ListingDefaultField,
  value: ListingDefaults[keyof ListingDefaults],
): string => KIND_FORMATTERS[field.kind](value);

export const defaultsToFieldValues = (defaults: ListingDefaults): FieldValues =>
  Object.fromEntries(
    setListingDefaultFields(defaults).map((field) => [
      field.field,
      defaultFieldValue(field, defaults[field.key]),
    ]),
  );

export const listingFormClass = (template: ListingTemplate): string =>
  [
    "listing-form--templated",
    template.signature.daily !== undefined ? "listing-form--hide-type" : "",
    template.signature.dated === false ? "listing-form--hide-date" : "",
    template.signature.daily === false ? "listing-form--no-daily" : "",
    template.location === false ? "listing-form--no-location" : "",
  ]
    .filter(Boolean)
    .join(" ");

const listingFormClassFor = (
  template: ListingTemplate | null,
  defaults: ListingDefaults,
): string | undefined => {
  const classes = [
    template ? listingFormClass(template) : "",
    listingDefaultFormClasses(defaults),
  ]
    .filter(Boolean)
    .join(" ");
  return classes || undefined;
};

export const listingFormClassAttr = (
  template: ListingTemplate | null,
  defaults: ListingDefaults,
): { class?: string } => {
  const classes = listingFormClassFor(template, defaults);
  return classes ? { class: classes } : {};
};
