/**
 * The site-page entity page: the shared Site-content tabbed page with an
 * extra Items tab slotted in — Edit / Items / Images / Actions. Pages are
 * Site-gated. The delete confirmation, the update POST, and every
 * item-manager POST keep their own routes in site-pages.ts, so this file
 * owns only the GET surface.
 */

import { records } from "#db/record-table.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { sitePageRecord } from "#shared/records/site-pages.ts";
import { recordPageIds } from "#shared/rest/record.ts";
import { deleteLabelKeyOf } from "#templates/admin/delete-page.tsx";
import {
  sitePageEditPanel,
  sitePageItemsPanel,
} from "#templates/admin/site-pages.tsx";
import type { SitePage } from "#types";
import { writeFormTab } from "./entity-write-tab.ts";
import { defineSiteContentPage } from "./site-content-page.ts";
import { buildEditModel } from "./site-pages-data.ts";

/** The page's contents manager. Edit-like (it mutates the page), so it hides in
 * read-only mode alongside the Edit tab. */
const itemsTab = writeFormTab<SitePage>(
  "items",
  "entity.tab.items",
  async (page) => sitePageItemsPanel(await buildEditModel(page)),
);

/** The tabbed site-page page. */
export const sitePageEntityPage: EditEntityPage<SitePage> =
  defineSiteContentPage<SitePage>({
    ...recordPageIds(sitePageRecord),
    deleteLabelKey: deleteLabelKeyOf(sitePageRecord),
    editPanel: sitePageEditPanel,
    extraTabs: [itemsTab],
    itemType: "page",
    load: (id) => records.site_pages.find(id),
    navRoute: "sitePages",
  });
