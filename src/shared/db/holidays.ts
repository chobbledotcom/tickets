/**
 * Holidays table operations
 */

import { cachedPart, fillRows } from "#db/fill-together.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { requestCachedRows } from "#db/table-cache.ts";
import { filter } from "#fp";
import type { HOLIDAY_FIELDS } from "#shared/records/holiday-fields.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { todayInTz } from "#shared/timezone.ts";

export type Holiday = DecodedRowOf<"holidays">;

/** The dates carry the `DateString` a boundary checks before a write. */
export type HolidayInput = FieldsInput<typeof HOLIDAY_FIELDS>;

/** Every holiday in start order, cached for the request. The name is
 * decrypted by its codec. */
const holidayRows = from(tables.holidays).sortedBy("startDate").everyColumn();
export const holidays = requestCachedRows(tables.holidays, () => holidayRows);

/**
 * Get active holidays (end_date >= today) for date computation (from cache).
 * "today" is computed in the configured timezone.
 */
export const getActiveHolidays = async (): Promise<Holiday[]> => {
  const all = await holidays.getAll();
  if (all.length === 0) return all;
  const today = todayInTz(settingsRead.timezone);
  return filter((h: Holiday) => h.endDate >= today)(all);
};

export const holidayRowsRead = fillRows(
  holidayRows,
  holidays.prime,
  holidays.needsPrimary,
);

export const activeHolidaysPart = () =>
  cachedPart([holidayRowsRead], getActiveHolidays);
