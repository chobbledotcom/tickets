/**
 * The site-page entity page: the shared Site-content tabbed page with an
 * extra Items tab slotted in — Edit / Items / Images / Actions. Pages are
 * Site-gated. The delete confirmation, the update POST, and every
 * item-manager POST keep their own routes in site-pages.ts, so this file
 * owns only the GET surface.
 */

import { records } from "#db/record-table.ts";
import {
  type EditEntityPage,
  writeFormTab,
} from "#features/admin/entity-write-tab.ts";
import { defineSiteContentPage } from "#features/admin/site-content-page.ts";
import { recordPageIds } from "#shared/rest/record.ts";
import { deleteLabelKeyOf } from "#templates/admin/delete-page.tsx";
import type { SitePage } from "#types";
import { buildEditModel } from "./admin-data.ts";
import { sitePageEditPanel, sitePageItemsPanel } from "./admin-templates.tsx";
import { sitePageRecord } from "./record.ts";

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
