import type { Holiday, HolidayInput } from "#features/holidays/db.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { doAuthenticatedFormRequest, lastRecordOf } from "./request.ts";

/** A hand-built holiday row, for tests that sort or fold without a database. */
export const testHoliday = (overrides: Partial<Holiday> = {}): Holiday => ({
  endDate: "2026-12-25",
  id: 1,
  name: "Test Holiday",
  startDate: "2026-12-25",
  ...overrides,
});

/** The fixture takes the dates as the plain strings a caller writes. They
 *  parse through the shared rule before the input can carry them. */
export const createTestHoliday = (
  overrides: { endDate?: string; name?: string; startDate?: string } = {},
): Promise<Holiday> => {
  const input: HolidayInput = {
    endDate: parseDateStringOrThrow(
      overrides.endDate ?? "2026-12-25",
      "the test holiday end date",
    ),
    name: overrides.name ?? "Test Holiday",
    startDate: parseDateStringOrThrow(
      overrides.startDate ?? "2026-12-25",
      "the test holiday start date",
    ),
  };

  return doAuthenticatedFormRequest(
    "/admin/holidays",
    {
      endDate: input.endDate,
      name: input.name,
      startDate: input.startDate,
    },
    lastRecordOf(async () => {
      const { holidays } = await import("#features/holidays/db.ts");
      return holidays.getAll();
    }),
    "create holiday",
  );
};
