/**
 * Admin holiday management routes - owner only. Both doors read the one
 * holiday record declaration.
 */

import {
  defineAdminRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { htmlResponse } from "#features/http/response.ts";
import {
  applyDemoOverrides,
  HOLIDAY_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import { getFlash } from "#shared/flash-context.ts";
import { formInput } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { holidayPage } from "./admin-page.ts";
import { HOLIDAY_FIELDS } from "./fields.ts";
import { getHolidayForm } from "./form.ts";
import { holidayRecord } from "./record.ts";
import { holidayDeletePage, holidayPages } from "./templates.tsx";

/* jscpd:ignore-start -- declarative record-page route config */
const pages = recordPages(holidayRecord, {
  form: getHolidayForm(),
  preprocessForm: (form) => applyDemoOverrides(form, HOLIDAY_DEMO_FIELDS),
  renderCreateError: async (session, form, error) =>
    htmlResponse(
      holidayPages.listPage(
        await holidayRecord.getAll(),
        session,
        undefined,
        error,
        form,
      ),
      400,
    ),
  renderDelete: holidayDeletePage,
  renderEditError: holidayPage.renderEditError,
  renderList: (holidays, session, success) =>
    holidayPages.listPage(holidays, session, success, getFlash().error),
  toInput: formInput(HOLIDAY_FIELDS),
});
/* jscpd:ignore-end */

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(holidayRecord, pages, holidayPage),
});
