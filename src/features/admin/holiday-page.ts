/**
 * The holiday entity page: one owner-only Edit / Actions surface under
 * /admin/holidays/:id. Mutation handlers stay in holidays.ts.
 */

import type { Holiday } from "#db/holidays.ts";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { holidayRecord } from "#shared/records/holidays.ts";
import { HolidayEditPanel } from "#templates/admin/holidays.tsx";

import { recordPanelPage } from "./record-edit-page.ts";

export const holidayPage: EditEntityPage<Holiday> = recordPanelPage(
  holidayRecord,
  (holiday, submitted) => HolidayEditPanel({ holiday, ...submitted }),
  { navRoute: "holiday" },
);
