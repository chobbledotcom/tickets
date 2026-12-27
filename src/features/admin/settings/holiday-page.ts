/**
 * The holiday entity page: one owner-only Edit / Actions surface under
 * /admin/holidays/:id. Mutation handlers stay in holidays.ts.
 */

import type { Holiday } from "#db/holidays.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { recordPanelPage } from "#features/admin/record-edit-page.ts";
import { holidayRecord } from "#shared/records/holidays.ts";
import { HolidayEditPanel } from "#templates/admin/settings/holidays.tsx";

export const holidayPage: EditEntityPage<Holiday> = recordPanelPage(
  holidayRecord,
  (holiday, submitted) => HolidayEditPanel({ holiday, ...submitted }),
  { navRoute: "holiday" },
);
