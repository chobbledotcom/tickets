/**
 * The holiday record: its table, its one write rule, and its admin surface.
 * The pages and the JSON API both read this declaration.
 */

import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { allHolidaysPart, type Holiday, type HolidayInput } from "./db.ts";

/** The one holiday rule: an end on or after the day the holiday starts. Both
 * doors answer this message. */
export const holidayRule = (input: HolidayInput): Result<HolidayInput> =>
  input.endDate < input.startDate
    ? errorResult(t("error.end_date_before_start"))
    : okResult(input);

export const holidayRecord = defineNamedRowRecord<
  RecordShapeOf<Holiday, HolidayInput>
>()({
  allPart: allHolidaysPart,
  api: ADMIN_API_RESOURCES.holidays,
  nameLabel: "holidays.name_label",
  rule: holidayRule,
  surface: "holidays",
  table: tables.holidays,
});
