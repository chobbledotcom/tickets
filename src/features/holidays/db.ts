/**
 * Holidays table operations
 */

import { projectPart } from "#db/fill-together.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { filter } from "#fp";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { todayInTz } from "#shared/timezone/index.ts";
import type { HOLIDAY_FIELDS } from "./fields.ts";

export type Holiday = DecodedRowOf<"holidays">;

/** The dates carry the `DateString` a boundary checks before a write. */
export type HolidayInput = FieldsInput<typeof HOLIDAY_FIELDS>;

/** Every holiday in start order, cached for the request. The name is
 * decrypted by its codec. */
export const { cache: holidays, part: allHolidaysPart } = requestCachedTable(
  tables.holidays,
  "startDate",
);

const onlyActiveHolidays = (all: Holiday[]): Holiday[] => {
  if (all.length === 0) return all;
  const today = todayInTz(settingsRead.timezone);
  return filter((h: Holiday) => h.endDate >= today)(all);
};

/**
 * Get active holidays (end_date >= today) for date computation (from cache).
 * "today" is computed in the configured timezone.
 */
export const getActiveHolidays = async (): Promise<Holiday[]> =>
  onlyActiveHolidays(await holidays.getAll());

export const activeHolidaysPart = () =>
  projectPart(allHolidaysPart(), onlyActiveHolidays);
