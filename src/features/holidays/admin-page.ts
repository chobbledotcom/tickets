/**
 * The holiday entity page: one owner-only Edit / Actions surface under
 * /admin/holidays/:id. Mutation handlers stay in admin-routes.ts.
 */

import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import type { Holiday } from "./db.ts";
import { holidayRecord } from "./record.ts";
import { HolidayEditPanel } from "./templates.tsx";

export const holidayPage: EditEntityPage<Holiday> = recordPanelPage(
  holidayRecord,
  (holiday, submitted) => HolidayEditPanel({ holiday, ...submitted }),
  { navRoute: "holiday" },
);
