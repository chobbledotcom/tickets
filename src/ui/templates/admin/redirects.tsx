/**
 * Admin redirect page templates. The list and add pages come from
 * {@link defineRecordPages}, and the delete page from {@link recordDeletePage}.
 * A redirect has no page of its own to edit.
 */

import type { Redirect } from "#db/redirects.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { REDIRECT_FIELDS } from "#shared/records/redirect-fields.ts";
import { redirectRecord } from "#shared/records/redirects.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordDeletePage } from "#templates/admin/delete-page.tsx";
import { fieldTableColumns } from "#templates/admin/field-columns.tsx";
import {
  type AdminResourcePages,
  catalogParagraph,
  defineRecordPages,
  deleteLinkColumn,
  formFields,
} from "#templates/admin/resource-pages.tsx";
import { getRedirectForm } from "#templates/fields/redirect.ts";

const redirectColumns = (): TableColumn<Redirect>[] => [
  ...fieldTableColumns(REDIRECT_FIELDS),
  deleteLinkColumn((redirect: Redirect) =>
    adminPath("redirectDelete", { id: redirect.id }),
  ),
];

export const getRedirectPages = (): AdminResourcePages<Redirect> =>
  defineRecordPages(redirectRecord, {
    list: {
      add: "redirects.add_redirect",
      columns: redirectColumns(),
      empty: catalogParagraph("redirects.none"),
      guide: "settings",
      intro: catalogParagraph("redirects.intro"),
    },
    renderFields: formFields(getRedirectForm),
    resource: "redirects",
  });

export const redirectDeletePage = recordDeletePage<Redirect>("redirectDelete", {
  name: (redirect) => redirect.fromPath,
});
