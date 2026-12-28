/**
 * Shared Notes, Images, and Attributes tabs and POST routes for stock items
 * and stock locations. One factory wires both records identically.
 */

import { settingsRead } from "#db/settings/read.ts";
import { panelTab, writeFormTab } from "#features/admin/entity-write-tab.ts";
import { destinationRoutes } from "#features/admin/route-tables.ts";
import { attributeChoicesPart } from "#features/attributes/db.ts";
import { RecordAttributesPanel } from "#features/attributes/templates.tsx";
import { STAFF_FORM, STAFF_MULTIPART } from "#features/auth.ts";
import { createIdEntityHandler, type EntityLoader } from "#features/entity.ts";
import { ItemImagesPanel } from "#features/images/admin-templates.tsx";
import {
  imagePanelRoutes,
  itemImagesPart,
} from "#features/images/item-routes.ts";
import { redirect } from "#features/response.ts";
import { featureRoutes, formGuardAt } from "#features/route-gates.ts";
import { t } from "#i18n";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { parseIdList } from "#shared/validation/params.ts";
import { StockLabelPanel } from "#templates/admin/stock/labels.tsx";
import { isOwnerRole } from "#types";
import {
  bindNoteRoutes,
  panelsWithNotes,
  recordNoteFeature,
} from "./record-notes.ts";

import { STOCK_EDITS } from "./stock-edit.ts";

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

  const withNotes = panelsWithNotes(notes.page);

  const imagesTab = writeFormTab<Row>(
    "images",
    "entity.tab.images",
    withNotes(
      (row) => itemImagesPart(kind, row.id, `${meta.basePath}/${row.id}`),
      ItemImagesPanel,
    ),
    () => isStorageEnabled(),
  );

  const attributesTab = writeFormTab<Row>(
    "attributes",
    "entity.tab.attributes",
    withNotes(
      (row) => attributeChoicesPart(kind, row.id),
      ({ options, selected }, row, { session }) =>
        RecordAttributesPanel({
          action: `${meta.basePath}/${row.id}/attributes`,
          attributes: options,
          canManageAttributes: isOwnerRole(session.adminLevel),
          recordName: row.name,
          revision: row.revision,
          selectedOptionIds: new Set(selected),
        }),
    ),
    () => settingsRead.features.attributes,
  );

  const attributesPost = createIdEntityHandler(load)(
    formGuardAt(attributeDestination),
  )(async (row, _session, form) => {
    const path = `${meta.basePath}/${row.id}/attributes`;
    const submitted = parseIdList(
      form,
      "optionIds",
      t("attributes.record.invalid_choice"),
    );
    if (!submitted.ok) return redirect(path, submitted.error, false);
    const verdict = await STOCK_EDITS[kind].updateFromBody(row.id, {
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
      auth: { form: STAFF_FORM, multipart: STAFF_MULTIPART },
      itemType: kind,
      load,
      nameOf: (row: Row) => row.name,
    }),
    ...featureRoutes(
      "attributes",
      destinationRoutes({
        [attributeDestination]: { post: attributesPost },
      }),
    ),
  };

  return {
    pageConfig: {
      banner: notes.page.banner,
      extraTabs: [labelTab, imagesTab, attributesTab],
      proseExtra: notes.page.noteLinkFor((row: Row) => row),
    },
    routes,
    withNotes,
  };
};
