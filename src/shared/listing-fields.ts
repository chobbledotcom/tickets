// effects: pure
/**
 * Lightweight listing field parsing - no heavy dependencies.
 * Shared by client bundle (admin.ts) and server code.
 */

import { commaParts } from "#shared/split.ts";
import {
  CONTACT_FIELDS,
  type ContactField,
  isContactField,
  type ListingFields,
} from "#types";

/** Parse a comma-separated fields string into individual ContactField names */
export const parseListingFields = (fields: ListingFields): ContactField[] =>
  commaParts(fields).filter(isContactField);

/** The one stored form of a contact-fields setting: the parser's own read of
 * the string, comma-joined back together. Every write to the listings table
 * passes its fields through this. A stored token is then a whole trimmed
 * token, and the badge SQL can compare tokens exactly. */
export const storedListingFields = (fields: string): ListingFields =>
  commaParts(fields).join(",") as ListingFields;

/** Ensure "email" is included in an listing fields setting */
export const withRequiredEmail = (fields: ListingFields): ListingFields => {
  const parsed = parseListingFields(fields);
  return parsed.includes("email")
    ? fields
    : storedListingFields(["email", ...parsed].join(","));
};

/**
 * Determine which contact fields to collect for multiple listings.
 * Returns the union of all field settings, sorted by canonical CONTACT_FIELDS order.
 */
export const mergeListingFields = (
  fieldSettings: ListingFields[],
): ListingFields => {
  if (fieldSettings.length === 0) return storedListingFields("");
  const allFields = new Set<string>();
  for (const setting of fieldSettings) {
    for (const f of parseListingFields(setting)) {
      allFields.add(f);
    }
  }
  return storedListingFields(
    CONTACT_FIELDS.filter((f) => allFields.has(f)).join(","),
  );
};

/** The merged contact-fields setting for a page's listings: every listing's
 * own setting, folded into one. Takes anything with a listing that names its
 * contact fields, so this module stays free of booking-model imports. */
export const getTicketFieldsSetting = (
  listings: ReadonlyArray<{ listing: { fields: ListingFields } }>,
): ListingFields => mergeListingFields(listings.map((e) => e.listing.fields));
