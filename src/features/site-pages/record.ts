/**
 * The site-page record: its table, its one write rule, and its custom write
 * commands. Both the HTML form routes and the JSON API write through this one
 * declaration.
 */

import { records } from "#db/record-table.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { SITE_PAGE_RECORD_FIELDS } from "#shared/records/content-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { indexedResultWrites } from "#shared/rest/record-command.ts";
import { errorResult, okResult } from "#shared/result.ts";
import type { SitePage, SitePageNavRow } from "#types";
import { isReservedSlug } from "./core.ts";
import {
  createSitePage,
  type SitePageWriteInput,
  sitePages,
  updateSitePage,
} from "./db.ts";
import { deleteSitePageWithEdges } from "./items-db.ts";

/** The one site-page rule: the public site reserves some slugs, so a page
 *  cannot take one. Both doors answer the same refusal. */
export const sitePageRule = (input: SitePageWriteInput) =>
  isReservedSlug(input.slug)
    ? errorResult(t("site.pages.error.reserved"))
    : okResult(input);

export const sitePageRecord = defineNamedRowRecord<
  RecordShapeOf<SitePage, SitePageWriteInput, SitePage, never, SitePageNavRow>
>()({
  api: ADMIN_API_RESOURCES["site-pages"],
  fields: SITE_PAGE_RECORD_FIELDS,
  // The list page shows the nav columns only.
  getAll: () => sitePages.getAll(),
  load: records.site_pages.find,
  nameLabel: "site.pages.name_label",
  onePart: records.site_pages.onePart,
  rule: sitePageRule,
  surface: "sitePages",
  write: indexedResultWrites(
    { create: createSitePage, update: updateSitePage },
    {
      destroy: (page) => deleteSitePageWithEdges(page.id),
      takenKey: "site.pages.error.slug_taken",
      transaction: "shared",
    },
  ),
});
