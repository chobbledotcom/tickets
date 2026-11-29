/**
 * Admin redirect page templates. The list, add, and delete pages come from
 * {@link defineRecordPages}. A redirect has no page of its own to edit.
 */

import type { Redirect } from "#db/redirects.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { REDIRECT_FIELDS } from "#shared/records/redirect-fields.ts";
import { redirectRecord } from "#shared/records/redirects.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { fieldTableColumns } from "#templates/admin/field-columns.tsx";
import {
  type AdminResourcePages,
  catalogParagraph,
  confirmDeleteSpec,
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
    delete: confirmDeleteSpec<Redirect>({
      confirmName: (redirect) => escapeHtml(redirect.fromPath),
      label: t("redirects.delete.confirm_label"),
      name: (redirect) => redirect.fromPath,
      resource: "redirects",
    }),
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
