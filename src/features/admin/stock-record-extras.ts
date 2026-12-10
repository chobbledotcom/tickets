/**
 * Shared Notes, Images, and Attributes tabs and POST routes for stock items
 * and stock locations. One factory wires both records identically.
 */

import {
  ATTRIBUTE_OPTION_LINKS,
  selectableAttributes,
  splitOptionIds,
} from "#db/attributes.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { writeFormTab } from "#routes/admin/entity-write-tab.ts";
import { destinationRoutes } from "#routes/admin/route-tables.ts";
import { STAFF_FORM, STAFF_MULTIPART } from "#routes/auth.ts";
import type { EntityLoader } from "#routes/entity.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { RecordAttributesPanel } from "#templates/admin/attributes.tsx";
import { isOwnerRole } from "#types";
import { imagePanelRoutes, loadItemImagesPanel } from "./item-images.ts";
import { createRecordChoicePost } from "./listing-choice-post.ts";
import { bindNoteRoutes, recordNoteFeature } from "./record-notes.ts";

/* jscpd:ignore-start -- static stock record metadata */
const STOCK_EXTRAS_META = {
  stock_item: {
    attributesDestination: "stockItemAttributes",
    basePath: "/admin/stock/items",
    noteDestination: "stockItemNote",
    table: tables.stock_items,
  },
  stock_location: {
    attributesDestination: "stockLocationAttributes",
    basePath: "/admin/stock/locations",
    noteDestination: "stockLocationNote",
    table: tables.stock_locations,
  },
} as const;
/* jscpd:ignore-end */

type StockExtrasKind = keyof typeof STOCK_EXTRAS_META;

/** Build the Notes banner/routes, Images tab/routes, and Attributes tab/POST
 *  for one stock record kind (`stock_item` or `stock_location`). */
export const stockRecordExtras = <
  Row extends { readonly id: number; readonly name: string },
>(
  kind: StockExtrasKind,
  load: EntityLoader<Row>,
) => {
  const meta = STOCK_EXTRAS_META[kind];
  const optionLinks = ATTRIBUTE_OPTION_LINKS[kind];
  const loadSelectable = selectableAttributes(kind);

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

  const attributesTab = writeFormTab<Row>(
    "attributes",
    "entity.tab.attributes",
    async (row, ctx) => {
      const [attributes, selectedIds] = await Promise.all([
        loadSelectable(),
        optionLinks.getIds(row.id),
      ]);
      return RecordAttributesPanel({
        action: `${meta.basePath}/${row.id}/attributes`,
        attributes,
        canManageAttributes: isOwnerRole(ctx.session.adminLevel),
        recordName: row.name,
        selectedOptionIds: new Set(selectedIds),
      });
    },
    () => settingsRead.features.attributes,
  );

  const attributesPost = createRecordChoicePost({
    feature: "attributes",
    fieldName: "optionIds",
    label: "Attributes",
    load,
    noun: "option",
    pattern: meta.attributesDestination,
    redirectTo: (id) => `${meta.basePath}/${id}/attributes`,
    saveIds: optionLinks.setIdsTx,
    selectIds: async (tx, ids) =>
      (await splitOptionIds(tx, kind, ids)).selectable,
    successMessage: () => t("attributes.record.saved"),
    table: meta.table,
  });

  const routes = {
    ...bindNoteRoutes(meta.basePath, "id", notes.routes),
    ...imagePanelRoutes({
      auth: { form: STAFF_FORM, multipart: STAFF_MULTIPART },
      itemType: kind,
      load,
      nameOf: (row: Row) => row.name,
    }),
    ...destinationRoutes({
      [meta.attributesDestination]: { post: attributesPost },
    }),
  };

  return {
    pageConfig: {
      banner: notes.page.banner,
      extraTabs: [imagesTab, attributesTab],
      proseExtra: notes.page.noteLinkFor((row: Row) => row),
    },
    routes,
  };
};
