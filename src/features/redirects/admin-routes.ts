/**
 * Admin redirect routes - owner only. Both doors read the one redirect record
 * declaration. A redirect is added and deleted, never edited.
 */

import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import { REDIRECT_FIELDS } from "./fields.ts";
import { getRedirectForm } from "./form.ts";
import { redirectRecord } from "./record.ts";
import { getRedirectPages, redirectDeletePage } from "./templates.tsx";

const pages = recordPages(redirectRecord, {
  form: getRedirectForm(),
  renderDelete: redirectDeletePage,
  ...pageRenders(getRedirectPages),
  toInput: formInput(REDIRECT_FIELDS),
});

export const adminHandlers = defineAdminRoutes(pages);
