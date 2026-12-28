/**
 * The site-page entity page: the shared Site-content tabbed page with an
 * extra Items tab slotted in — Edit / Items / Images / Actions. Pages are
 * Site-gated. The delete confirmation, the update POST, and every
 * item-manager POST keep their own routes in site-pages.ts, so this file
 * owns only the GET surface.
 */

import { records } from "#db/record-table.ts";
import { panelPart } from "#features/admin/entity-pages.ts";
import {
  type EditEntityPage,
  writeFormTab,
} from "#features/admin/entity-write-tab.ts";
import { defineRecordContentPage } from "#features/admin/site-content-page.ts";
import type { SitePage } from "#types";
import { buildEditModelPart } from "./admin-data.ts";
import { sitePageEditPanel, sitePageItemsPanel } from "./admin-templates.tsx";
import { sitePageRecord } from "./record.ts";

/** The page's contents manager. Edit-like (it mutates the page), so it hides in
 * read-only mode alongside the Edit tab. */
const itemsTab = writeFormTab<SitePage>(
  "items",
  "entity.tab.items",
  panelPart(buildEditModelPart, (modelFor, page) =>
    sitePageItemsPanel(modelFor(page)),
  ),
);

/** The tabbed site-page page. */
export const sitePageEntityPage: EditEntityPage<SitePage> =
  defineRecordContentPage(sitePageRecord, {
    editPanel: sitePageEditPanel,
    entityPart: records.site_pages.onePart,
    extraTabs: [itemsTab],
    itemType: "page",
    navRoute: "sitePages",
  });
