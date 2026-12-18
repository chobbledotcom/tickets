/**
 * Shared Notes, Images, and Attributes tabs and POST routes for stock items
 * and stock locations. One factory wires both records identically.
 */

import {
  ATTRIBUTE_OPTION_LINKS,
  selectableAttributes,
} from "#db/attributes.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { panelTab, writeFormTab } from "#routes/admin/entity-write-tab.ts";
import {
  imagePanelRoutes,
  loadItemImagesPanel,
} from "#routes/admin/item-images.ts";
import {
  bindNoteRoutes,
  recordNoteFeature,
} from "#routes/admin/record-notes.ts";
import { destinationRoutes } from "#routes/admin/route-tables.ts";
import type { EntityLoader, IdParam } from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { RecordAttributesPanel } from "#templates/admin/settings/attributes.tsx";
import { StockLabelPanel } from "#templates/admin/stock/labels.tsx";
import { isOwnerRole } from "#types";

import { STOCK_EDITS } from "./edit.ts";

/** Build the Notes banner/routes, Label tab, Images tab/routes, and Attributes
 *  tab/POST for one stock record kind (`stock_item` or `stock_location`). */
export const stockRecordExtras = <
  Row extends {
    readonly id: number;
    readonly name: string;
    readonly revision: number;
    readonly scanToken: string;
  },
>(
  kind: StockTargetKind,
  load: EntityLoader<Row>,
) => {
  const meta = STOCK_SYSTEM.targets[kind];
  const attributeDestination = `${meta.singular}Attributes` as const;
  const loadSelectable = selectableAttributes(kind);

  const notes = recordNoteFeature({
    entityKind: kind,
    loadRecord: load,
    nameOf: (row: Row) => row.name,
    noteBasePath: (id) => `${meta.basePath}/${id}/note`,
    notePattern: `${meta.basePath}/:id/note`,
    recordPagePath: (id) => `${meta.basePath}/${id}`,
    route: `${meta.singular}Note`,
  });

  const labelTab = panelTab<Row>("label", "entity.tab.label", (row) =>
    Promise.resolve(
      StockLabelPanel({ id: row.id, kind, scanToken: row.scanToken }),
    ),
  );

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
        ATTRIBUTE_OPTION_LINKS[kind].getIds(row.id),
      ]);
      return RecordAttributesPanel({
        action: `${meta.basePath}/${row.id}/attributes`,
        attributes,
        canManageAttributes: isOwnerRole(ctx.session.adminLevel),
        recordName: row.name,
        revision: row.revision,
        selectedOptionIds: new Set(selectedIds),
      });
    },
    () => settingsRead.features.attributes,
  );

  const exists = stockRowExistsPrimary(tables[meta.table]);

  const attributesPost = (request: Request, { id }: IdParam) =>
    formGuardAt(attributeDestination)(request, async (_session, form) => {
      if (!settingsRead.features.attributes || !(await exists(id))) {
        return notFoundResponse();
      }
      const path = `${meta.basePath}/${id}/attributes`;
      const submitted = form.getPositiveIdArray("optionIds");
      if (!submitted.ok)
        return redirect(path, t("attributes.record.invalid_choice"), false);
      const verdict = await STOCK_EDITS[kind].updateFromBody(id, {
        attribute_option_ids: submitted.value,
        attributeRefusalMessage: t("attributes.record.invalid_choice"),
        revision: formRevisionOrNull(form),
      });
      return verdict.kind === "written"
        ? redirect(path, t("attributes.record.saved"), true)
        : pageFailureResponse(verdict, path);
    });

  const routes = {
    ...bindNoteRoutes(meta.basePath, "id", notes.routes),
    ...imagePanelRoutes({
      itemType: kind,
      load,
      nameOf: (row: Row) => row.name,
    }),
    ...destinationRoutes({
      [attributeDestination]: { post: attributesPost },
    }),
  };

  return {
    pageConfig: {
      banner: notes.page.banner,
      extraTabs: [labelTab, imagesTab, attributesTab],
      proseExtra: notes.page.noteLinkFor((row: Row) => row),
    },
    routes,
  };
};
