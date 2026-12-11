/**
 * Listing Defaults settings page — owner only.
 *
 * GET renders the form. POST parses every defaultable field, sets only the
 * ones the operator gave a value to, validates them, and saves the blob.
 * Saving bumps the settings version, so listings inheriting defaults pick up
 * the change on their next read (defaults resolve live — see
 * `resolveListingDefaults`).
 */

import { invalidateListingsCache } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import { settingsHandler } from "#routes/admin/settings/helpers.ts";
import { authPageAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import type { FormParams } from "#shared/form-data.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  LISTING_DEFAULT_FIELDS,
  type ListingDefaultField,
  type ListingDefaultKind,
  type ListingDefaults,
  listingDefaultInputName,
  listingDefaultLabelKey,
} from "#shared/listing-defaults.ts";
import { validateSafeServerFetchUrl } from "#shared/url-safety.ts";
import { parseNonNegativeInt } from "#shared/validation/number.ts";
import { adminListingDefaultsPage } from "#templates/admin/settings/listing-defaults.tsx";

/** One field's parse outcome: a value to set, an error, or neither (unset). */
type FieldParse = { value?: unknown; error?: string };

/** The parsed defaults plus the first validation error, if any. `value` always
 * holds whatever parsed cleanly. A non-null `error` means the handler rejects
 * it. */
type ParseResult = { value: ListingDefaults; error: string | null };

/** The site button text box. It is not a listing default. The form stores it in
 * the defaults blob as the site-wide fallback. */
const BOOK_NOW_TEXT_FIELD = "bookNowText";

/** Read a field's submitted value from the form. */
const submitted = (field: ListingDefaultField, form: FormParams): string =>
  form.getString(listingDefaultInputName(field));

/** Parse one bool field's tri-state select into true/false/undefined. */
const parseBool = (raw: string): boolean | undefined =>
  raw === "1" ? true : raw === "0" ? false : undefined;

/** Parse one number field (a non-negative day count). Blank means unset, bad
 * means error. */
const parseNumberField = (
  field: ListingDefaultField,
  raw: string,
): FieldParse => {
  if (raw === "") return {};
  const value = parseNonNegativeInt(raw);
  return value === null
    ? {
        error: t("listing_defaults.error.number", {
          label: t(listingDefaultLabelKey(field)),
        }),
      }
    : { value };
};

/** Parse one URL field. Blank means unset, unsafe means error. */
const parseUrlField = (
  field: ListingDefaultField,
  form: FormParams,
): FieldParse => {
  // Demo mode blanks per-listing webhook URLs so demo users cannot configure
  // outbound callbacks. Refuse the webhook default the same way. Otherwise a
  // Use-defaults listing can resolve it and fire registration webhooks.
  if (field.field === "webhookUrl" && isDemoMode()) return {};
  const raw = submitted(field, form);
  if (raw === "") return {};
  const error = validateSafeServerFetchUrl(
    raw,
    t("fields.validation.url_https"),
  );
  return error ? { error } : { value: raw };
};

/** Parse the bookable-days default: only set when its enable box is ticked, with
 * at least one valid day (in canonical order). */
const parseDaysField = (form: FormParams): FieldParse => {
  if (!form.getFlag("defaultBookableDaysEnabled")) return {};
  const selection = form.getRepeatedPicklist(
    "defaultBookableDays",
    VALID_DAY_NAMES,
  );
  if (!selection.ok) {
    return {
      error: t("fields.validation.invalid_day", {
        day: selection.error,
        valid: VALID_DAY_NAMES.join(", "),
      }),
    };
  }
  if (selection.value.length === 0) {
    return { error: t("listing_defaults.days_required") };
  }
  return { value: selection.value };
};

/** Per-kind parser. The `Record` is keyed by {@link ListingDefaultKind}, so a
 * new kind is a compile error here rather than silently mis-parsed. The
 * settings control and the listing-form formatter dispatch the same way. */
const KIND_PARSERS: Record<
  ListingDefaultKind,
  (field: ListingDefaultField, form: FormParams) => FieldParse
> = {
  bool: (field, form) => ({ value: parseBool(submitted(field, form)) }),
  days: (_field, form) => parseDaysField(form),
  number: (field, form) => parseNumberField(field, submitted(field, form)),
  url: (field, form) => parseUrlField(field, form),
};

/** Dispatch one field to its kind's parser. */
const parseField = (field: ListingDefaultField, form: FormParams): FieldParse =>
  KIND_PARSERS[field.kind](field, form);

/** Read the site button text. Blank means the standard words. */
const parseBookNowText = (
  form: FormParams,
): { error: string | null; value: string } => {
  const value = form.getString(BOOK_NOW_TEXT_FIELD).trim();
  return {
    error:
      value.length > MAX_INPUT_LENGTH
        ? t("fields.validation.max_length", {
            label: t("listing_defaults.book_now_text.label"),
            max: MAX_INPUT_LENGTH,
          })
        : null,
    value,
  };
};

/**
 * Parse the form into a {@link ListingDefaults}. The logistics default is only
 * accepted when the feature is enabled. Returns the first validation error
 * encountered, or the assembled defaults.
 */
export const parseListingDefaultsForm = (
  form: FormParams,
  hasLogistics: boolean,
): ParseResult => {
  const bookNowText = parseBookNowText(form);
  const parsedFields = LISTING_DEFAULT_FIELDS.filter(
    (field) => field.field !== "usesLogistics" || hasLogistics,
  ).map((field) => ({
    key: field.key,
    ...parseField(field, form),
  }));
  const firstErrorIndex = parsedFields.findIndex(
    (entry) => entry.error !== undefined,
  );
  const kept =
    firstErrorIndex === -1
      ? parsedFields
      : parsedFields.slice(0, firstErrorIndex);
  const defaults = Object.fromEntries(
    kept.flatMap((entry) =>
      entry.value === undefined ? [] : [[entry.key, entry.value]],
    ),
  ) as ListingDefaults;
  const firstError = parsedFields[firstErrorIndex]?.error;
  if (firstError !== undefined) return { error: firstError, value: defaults };
  return {
    error: bookNowText.error,
    value:
      bookNowText.value === ""
        ? defaults
        : { ...defaults, bookNowText: bookNowText.value },
  };
};

/** GET /admin/listing-defaults — owner only. */
export const handleListingDefaultsGet: TypedRouteHandler<"GET /admin/listing-defaults"> =
  authPageAt("/admin/listing-defaults")((session, _request, flash) =>
    adminListingDefaultsPage(
      session,
      settings.listingDefaults,
      settings.features.logistics,
      settings.listingDefaults.bookNowText ?? "",
      flash.error,
      flash.success,
    ),
  );

/** POST /admin/listing-defaults — owner only. */
export const handleListingDefaultsPost = settingsHandler<ParseResult>({
  extract: (form) =>
    parseListingDefaultsForm(form, settings.features.logistics),
  log: () => t("listing_defaults.saved"),
  redirectTo: "/admin/listing-defaults",
  // validate() rejects a non-null error before save() runs, so save always has
  // a clean value to persist.
  save: async (result) => {
    await settings.update.listingDefaults(result.value);
    // Listings inherit defaults at the cache layer (`decryptListingWithCount`).
    // That cache has its own TTL and is not invalidated by settings writes.
    // Drop it here, or warm isolates serve stale inherited values until the
    // TTL lapses or an unrelated listing write clears it.
    invalidateListingsCache();
  },
  validate: (result) => result.error,
});
