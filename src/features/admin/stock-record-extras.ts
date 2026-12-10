/**
 * Shared Notes and Images tabs and POST routes for stock items and stock
 * locations. One factory wires both records identically.
 */

import { writeFormTab } from "#routes/admin/entity-write-tab.ts";
import { STAFF_FORM, STAFF_MULTIPART } from "#routes/auth.ts";
import type { EntityLoader } from "#routes/entity.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { imagePanelRoutes, loadItemImagesPanel } from "./item-images.ts";
import { bindNoteRoutes, recordNoteFeature } from "./record-notes.ts";

/* jscpd:ignore-start -- static stock record metadata */
const STOCK_EXTRAS_META = {
  stock_item: {
    basePath: "/admin/stock/items",
    noteDestination: "stockItemNote",
  },
  stock_location: {
    basePath: "/admin/stock/locations",
    noteDestination: "stockLocationNote",
  },
} as const;
/* jscpd:ignore-end */

type StockExtrasKind = keyof typeof STOCK_EXTRAS_META;

/** Build the Notes banner/routes and Images tab/routes for one stock record
 *  kind (`stock_item` or `stock_location`). */
export const stockRecordExtras = <
  Row extends { readonly id: number; readonly name: string },
>(
  kind: StockExtrasKind,
  load: EntityLoader<Row>,
) => {
  const meta = STOCK_EXTRAS_META[kind];

  const notes = recordNoteFeature({
    entityKind: kind,
    loadRecord: load,
    nameOf: (row: Row) => row.name,
    noteBasePath: (id) => `${meta.basePath}/${id}/note`,
    notePattern: `${meta.basePath}/:id/note`,
    recordPagePath: (id) => `${meta.basePath}/${id}`,
    route: meta.noteDestination,
  });

  const imagesTab = writeFormTab<Row>(
    "images",
    "entity.tab.images",
    (row) => loadItemImagesPanel(kind, row.id, `${meta.basePath}/${row.id}`),
    () => isStorageEnabled(),
  );

  const routes = {
    ...bindNoteRoutes(meta.basePath, "id", notes.routes),
    ...imagePanelRoutes({
      auth: { form: STAFF_FORM, multipart: STAFF_MULTIPART },
      itemType: kind,
      load,
      nameOf: (row: Row) => row.name,
    }),
  };

  return {
    pageConfig: {
      banner: notes.page.banner,
      extraTabs: [imagesTab],
      proseExtra: notes.page.noteLinkFor((row: Row) => row),
    },
    routes,
  };
};
