/**
 * The standard Edit / Actions page of one admin record. The record supplies
 * the read, the display name, and the page and delete destinations. The page
 * module supplies only the edit panel and its words.
 */

import {
  type AdminRecord,
  type FullRowOf,
  type RecordShape,
  recordPageIds,
} from "#shared/rest/record.ts";
import { loadWithSession } from "#shared/rest/record-pages.ts";
import { deleteLabelKeyOf } from "#templates/admin/delete-page.tsx";
import {
  defineEditEntityPage,
  type EditEntityPage,
  type EditEntityPageDef,
} from "./entity-write-tab.ts";

/** A record whose display name is its row name. */
type NamedShape = RecordShape & { row: { name: string } };

/** The facts a record's page module still supplies. The nav marks the list of
 * the record unless the page names another route. The delete button reads
 * the catalog stem of the record unless the page names another key. */
type RecordEditPageConfig<Shape extends NamedShape> = Omit<
  EditEntityPageDef<FullRowOf<Shape>>,
  "deleteDestination" | "deleteLabelKey" | "destination" | "load" | "recordId"
> & { deleteLabelKey?: string };

export const recordEditPage = <Shape extends NamedShape>(
  record: AdminRecord<Shape>,
  config: RecordEditPageConfig<Shape>,
): EditEntityPage<FullRowOf<Shape>> =>
  defineEditEntityPage({
    deleteLabelKey: deleteLabelKeyOf(record),
    ...config,
    ...recordPageIds(record),
    load: loadWithSession(record.load),
    navRoute: config.navRoute ?? record.list,
    recordId: (row) => row.id,
  });
