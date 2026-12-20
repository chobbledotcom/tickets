/**
 * Shared Notes, Images, and Attributes tabs and POST routes for stock items
 * and stock locations. One factory wires both records identically.
 */

import { attributeChoicesPart } from "#db/attributes.ts";
import { readPage } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import {
  type PageCtx,
  panelWithBanner,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import { panelTab, writeFormTab } from "#routes/admin/entity-write-tab.ts";
import { destinationRoutes } from "#routes/admin/route-tables.ts";
import { STAFF_FORM, STAFF_MULTIPART } from "#routes/auth.ts";
import { createIdEntityHandler, type EntityLoader } from "#routes/entity.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { getSessionPrivateKey } from "#shared/session-private-key.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { RecordAttributesPanel } from "#templates/admin/settings/attributes.tsx";
import { StockLabelPanel } from "#templates/admin/stock/labels.tsx";
import { isOwnerRole } from "#types";
import { imagePanelRoutes, loadItemImagesPanel } from "./item-images.ts";
import { bindNoteRoutes, recordNoteFeature } from "./record-notes.ts";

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

  const imagesTab = writeFormTab<Row>(
    "images",
    "entity.tab.images",
    (row) => loadItemImagesPanel(kind, row.id, `${meta.basePath}/${row.id}`),
    () => isStorageEnabled(),
  );

  const attributeData = async (row: Row, { session }: PageCtx) =>
    readPage({
      choices: attributeChoicesPart(kind, row.id),
      notes: notes.page.notesPartFor(row, await getSessionPrivateKey(session)),
    });

  const attributesTab: TabDef<Row> = {
    intent: "write-form",
    labelKey: "entity.tab.attributes",
    loadPanel: panelWithBanner({
      banner: (row, ctx, data) => notes.page.banner(row, ctx, data.notes),
      load: attributeData,
      render: (row, ctx, { choices }) =>
        RecordAttributesPanel({
          action: `${meta.basePath}/${row.id}/attributes`,
          attributes: choices.options,
          canManageAttributes: isOwnerRole(ctx.session.adminLevel),
          recordName: row.name,
          revision: row.revision,
          selectedOptionIds: new Set(choices.selected),
        }),
    }),
    slug: "attributes",
    visible: () => settingsRead.features.attributes,
  };

  const attributesPost = createIdEntityHandler(load)(
    formGuardAt(attributeDestination),
  )(async (row, _session, form) => {
    if (!settingsRead.features.attributes) return notFoundResponse();
    const path = `${meta.basePath}/${row.id}/attributes`;
    const submitted = form.getPositiveIdArray("optionIds");
    if (!submitted.ok)
      return redirect(path, t("attributes.record.invalid_choice"), false);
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
