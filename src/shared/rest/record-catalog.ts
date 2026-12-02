// effects: pure
/**
 * The catalog stem of each record that has a delete page. The stem is the
 * first part of the message keys that the pages of the record read. Examples
 * are `holidays.add.heading` and `holidays.delete.submit`. The table is keyed
 * by the delete route. A record finds its stem through the delete route of
 * its surface, so the record never names its stem.
 */

import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  deleteDestinationFor,
  type RecordSurface,
} from "#shared/rest/record-contract.ts";

/* jscpd:ignore-start -- static data, not code */
export const CATALOG_STEMS = {
  answerDelete: "questions.answer",
  apiKeyDelete: "api_keys",
  attributeDelete: "attributes",
  attributeOptionDelete: "attributes.option",
  builtSiteDelete: "built_sites",
  emailTemplateDelete: "bulk_email.template",
  groupDelete: "groups",
  holidayDelete: "holidays",
  imageDelete: "images",
  listingDelete: "listings_table",
  logisticsDelete: "logistics",
  modifierDelete: "modifiers",
  newsDelete: "news",
  questionDelete: "questions",
  redirectDelete: "redirects",
  reviewDelete: "reviews",
  sitePageDelete: "site.pages",
  statusDelete: "statuses",
  userDelete: "users",
} as const satisfies Partial<Record<AdminDestinationId, string>>;
/* jscpd:ignore-end */

/** A delete route that has a catalog stem. */
export type CatalogRoute = keyof typeof CATALOG_STEMS;

/** The stems by any delete route. */
const STEMS: Readonly<Partial<Record<AdminDestinationId, string>>> =
  CATALOG_STEMS;

/** The stem of a record that has a delete page. */
export const catalogStemOf = (record: RecordSurface): string => {
  const route = deleteDestinationFor(record);
  const stem = STEMS[route];
  if (stem === undefined) {
    throw new Error(`The delete route ${route} has no catalog stem`);
  }
  return stem;
};

/** The key of the name box on a record's delete page, when the key follows
 *  the usual `<stem>.name_label` form. Null means that the record declares no
 *  delete route that has a stem, so it has no such label. */
export const nameLabelKeyOrNull = (record: RecordSurface): string | null => {
  const stem =
    record.deleteDestination === undefined
      ? undefined
      : STEMS[record.deleteDestination];
  return stem === undefined ? null : `${stem}.name_label`;
};

/** The key of the delete button on a record's Actions tab, when the key
 *  follows the usual `<stem>.delete.submit` form. */
export const deleteLabelKeyOf = (record: RecordSurface): string =>
  `${catalogStemOf(record)}.delete.submit`;
