/**
 * Admin redirect routes - owner only. Both doors read the one redirect record
 * declaration. A redirect is added and deleted, never edited.
 */

import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { REDIRECT_FIELDS } from "#shared/records/redirect-fields.ts";
import { redirectRecord } from "#shared/records/redirects.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getRedirectPages,
  redirectDeletePage,
} from "#templates/admin/settings/redirects.tsx";
import { getRedirectForm } from "#templates/fields/redirect.ts";

const pages = recordPages(redirectRecord, {
  form: getRedirectForm(),
  renderDelete: redirectDeletePage,
  ...pageRenders(getRedirectPages),
  toInput: formInput(REDIRECT_FIELDS),
});

export const adminHandlers = defineAdminRoutes(pages);
