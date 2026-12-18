/**
 * The site-page entity page: the shared Site-content tabbed page with an
 * extra Items tab slotted in — Edit / Items / Images / Actions. Pages are
 * Site-gated. The delete confirmation, the update POST, and every
 * item-manager POST keep their own routes in site-pages.ts, so this file
 * owns only the GET surface.
 */

import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { sitePageRecord } from "#shared/records/site-pages.ts";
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
  defineSiteContentPage(sitePageRecord, {
    editPanel: sitePageEditPanel,
    extraTabs: [itemsTab],
    itemType: "page",
  });
