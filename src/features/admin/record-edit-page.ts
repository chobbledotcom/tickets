/**
 * The standard Edit / Actions page of one admin record. The record supplies
 * the read, the display name, and the page and delete destinations. The page
 * module supplies only the edit panel and its words.
 */

import type { SubmittedValueProps } from "#shared/form-data.ts";
import {
  type AdminRecord,
  type FullRowOf,
  type RecordShape,
  recordPageIds,
} from "#shared/rest/record.ts";
import { loadWithSession } from "#shared/rest/record-pages.ts";
import { reviewEdit } from "#shared/rest/review-edit.ts";
import { deleteLabelKeyOf } from "#templates/admin/delete-page.tsx";
import {
  defineEditEntityPage,
  type EditEntityPage,
  type EditEntityPageDef,
  submittedValueProps,
} from "./entity-write-tab.ts";

/** A record whose display name is its row name. */
type NamedShape = RecordShape & { row: { name: string } };

/** The facts a record's page module still supplies. The nav marks the list of
 * the record unless the page names another route. The delete button reads
 * the catalog stem of the record unless the page names another key. */
type RecordEditPageConfig<Shape extends NamedShape> = Omit<
  EditEntityPageDef<FullRowOf<Shape>>,
  | "deleteDestination"
  | "deleteLabelKey"
  | "deleteVisible"
  | "destination"
  | "load"
> & { deleteLabelKey?: string };

export const recordEditPage = <Shape extends NamedShape>(
  record: AdminRecord<Shape>,
  config: RecordEditPageConfig<Shape>,
): EditEntityPage<FullRowOf<Shape>> =>
  defineEditEntityPage({
    deleteLabelKey: deleteLabelKeyOf(record),
    ...(record.deleteBlock === undefined
      ? {}
      : { deleteVisible: (row) => record.deleteBlock?.(row) === null }),
    ...config,
    ...recordPageIds(record),
    edit: (row, ctx, rejected) => {
      if (record.table && !record.write) {
        reviewEdit(ctx.tabHref("edit"), record.table, row);
      }
      return config.edit(row, ctx, rejected);
    },
    load: loadWithSession(record.load),
    navRoute: config.navRoute ?? record.list,
  });

/** The standard page of a record whose Edit tab is one panel. The panel
 *  reads the row and the values of a rejected save. */
export const recordPanelPage = <Shape extends NamedShape>(
  record: AdminRecord<Shape>,
  panel: (row: FullRowOf<Shape>, submitted: SubmittedValueProps) => JSX.Element,
  config: Omit<RecordEditPageConfig<Shape>, "edit"> = {},
): EditEntityPage<FullRowOf<Shape>> =>
  recordEditPage(record, {
    ...config,
    edit: (row, _ctx, rejected) =>
      Promise.resolve(panel(row, submittedValueProps(rejected))),
  });
