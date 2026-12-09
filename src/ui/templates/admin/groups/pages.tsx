/** The groups list and create pages. The section sub-nav holds the Add
 *  link, so the list has no Add button. */

import { entityReturnPath } from "#shared/admin-pages.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { groupRecord } from "#shared/records/groups.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { groupCreateFields } from "#templates/admin/groups/form.tsx";
import {
  catalogParagraph,
  defineRecordPages,
} from "#templates/admin/resource-pages.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession, Category, Group } from "#types";

const groupLink = (group: Group): JSX.Element => (
  <a href={entityReturnPath(adminPattern("groups"), group.id)}>{group.name}</a>
);

const groupColumns: readonly TableColumn<Group>[] = [
  translatedTableColumn("common.name", groupLink),
  translatedTableColumn("common.slug", (group) => group.slug),
];

export const groupPages = defineRecordPages(groupRecord, {
  fieldLayout: "sections",
  list: {
    columns: groupColumns,
    empty: catalogParagraph("groups.no_groups"),
    guide: true,
  },
  renderFields: groupCreateFields,
});

/** Render the group create page with optional category checkboxes. */
export const adminGroupNewPage = (
  session: AdminSession,
  error?: string,
  categories?: readonly Category[],
): string =>
  defineRecordPages(groupRecord, {
    fieldLayout: "sections",
    renderFields: () => groupCreateFields(categories),
  }).newPage(session, error);
