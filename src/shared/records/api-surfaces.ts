// effects: pure
/** Each record declares its API entry and its HTML routes together. The CLI
 *  only needs the wire schemas, not the HTML routes or the record commands. */

import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { RecordAreaId } from "#shared/admin-surface/ids.ts";
import type { RecordSurface } from "#shared/rest/record-surface.ts";

const API_RECORD_SURFACES = {
  "attendee-statuses": "settingsStatuses",
  attributes: "attributes",
  categories: "categories",
  // No HTML delete page exists. The list sets the JSON delete audience.
  "external-sources": {
    deleteDestination: "externalSources",
    list: "externalSources",
  },
  groups: "groups",
  holidays: "holidays",
  images: { deleteDestination: "imageDelete", list: "images" },
  // Only staff can delete, deactivate or reactivate a listing.
  listings: { deleteDestination: "listingDelete", list: "listings" },
  questions: "questions",
  redirects: { deleteDestination: "redirectDelete", list: "redirects" },
  // Only the HTML pages need Site. The Reviews API also works without it.
  reviews: { deleteDestination: "reviewDelete", list: "siteReviews" },
  "site-pages": "sitePages",
  "stock-items": "stockItems",
  "stock-locations": "stockLocations",
} as const satisfies Record<string, RecordAreaId | RecordSurface>;

export const apiRecord = <Name extends keyof typeof API_RECORD_SURFACES>(
  name: Name,
): {
  api: (typeof ADMIN_API_RESOURCES)[Name];
  surface: (typeof API_RECORD_SURFACES)[Name];
} => ({ api: ADMIN_API_RESOURCES[name], surface: API_RECORD_SURFACES[name] });
