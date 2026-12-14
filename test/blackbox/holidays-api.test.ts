/**
 * Holidays JSON API: owner CRUD, date-range and shape validation, and partial
 * updates. Role-gate enforcement is covered across all routes by
 * `admin-api-roles.test.ts` (JSON API) and
 * `test/integration/admin-role-matrix.test.ts` (HTML admin routes).
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { expectApiDeleteOk, expectJson } from "#test/blackbox/api.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const API = "/api/admin/holidays";

const HolidayRow = v.object({
  end_date: v.string(),
  id: v.number(),
  name: v.string(),
  start_date: v.string(),
});
const HolidayEnvelope = v.object({ holiday: HolidayRow });
const HolidayListEnvelope = v.object({ holidays: v.array(HolidayRow) });

describeWithEnv("blackbox > holidays api", { db: true }, () => {
  it("supports owner JSON CRUD, partial updates, and validation", async () => {
    const app = await loggedIn();
    const api = await openApi(app);

    // Empty list, then create out of date order and confirm start_date sorting.
    expect(expectJson(await api.get(API), 200, HolidayListEnvelope)).toEqual({
      holidays: [],
    });
    const laterRow = expectJson(
      await api.post(API, {
        end_date: "2030-03-05",
        name: "Later Start",
        start_date: "  2030-03-02  ",
      }),
      201,
      HolidayEnvelope,
    ).holiday;
    expect(laterRow.start_date).toBe("2030-03-02");

    const earlierRow = expectJson(
      await api.post(API, {
        end_date: "2030-03-04",
        name: "Earlier Start",
        start_date: "2030-03-01",
      }),
      201,
      HolidayEnvelope,
    ).holiday;

    const listed = expectJson(await api.get(API), 200, HolidayListEnvelope);
    expect(listed.holidays.map((row) => row.start_date)).toEqual([
      "2030-03-01",
      "2030-03-02",
    ]);

    // GET by id returns the created holiday row.
    expect(
      expectJson(await api.get(`${API}/${earlierRow.id}`), 200, HolidayEnvelope)
        .holiday,
    ).toEqual(earlierRow);

    // Create validation: missing fields, invalid date shapes, overlong name, bad range.
    await expectRefusedApiWrites(
      api,
      "POST",
      API,
      [
        [
          { end_date: "2026-01-02", start_date: "2026-01-01" },
          "name is required",
        ],
        [{ end_date: "2026-01-02", name: "X" }, "start_date is required"],
        [{ name: "X", start_date: "2026-01-01" }, "end_date is required"],
        [
          { end_date: "2026-08-31", name: "Unpadded", start_date: "2026-7-1" },
          "start_date has an invalid value",
        ],
        [
          {
            end_date: "2026-08-31",
            name: "Rollover",
            start_date: "2026-02-30",
          },
          "start_date has an invalid value",
        ],
        [
          {
            end_date: "2026-08-31",
            name: "Datetime",
            start_date: "2026-07-01T00:00",
          },
          "start_date has an invalid value",
        ],
        [
          { end_date: "2026-08-31", name: "Wording", start_date: "soon" },
          "start_date has an invalid value",
        ],
        [
          {
            end_date: "2026-08-31",
            name: "H".repeat(251),
            start_date: "2026-07-01",
          },
          "Holiday name must be 250 characters or fewer",
        ],
        [
          { end_date: "2026-12-20", name: "Bad", start_date: "2026-12-25" },
          "End date must be on or after the start date",
        ],
      ],
      API,
    );

    // Partial updates preserve untouched fields, trim padded dates, and enforce rules.
    const renamed = await api.put(`${API}/${earlierRow.id}`, {
      name: "Renamed Only",
    });
    expect(renamed.status).toBe(200);
    expect(v.parse(HolidayEnvelope, renamed.body).holiday).toEqual({
      ...earlierRow,
      name: "Renamed Only",
    });

    const redated = await api.put(`${API}/${earlierRow.id}`, {
      end_date: "2030-06-30",
      start_date: "  2030-06-01",
    });
    expect(redated.status).toBe(200);
    expect(v.parse(HolidayEnvelope, redated.body).holiday).toEqual({
      end_date: "2030-06-30",
      id: earlierRow.id,
      name: "Renamed Only",
      start_date: "2030-06-01",
    });

    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API}/${earlierRow.id}`,
      [
        [{ name: "" }, "name cannot be empty"],
        [{ name: 123 }, "name must be a string"],
        [{ start_date: "2030-02-30" }, "start_date has an invalid value"],
        [{ start_date: 42 }, "start_date has an invalid value"],
        [
          { start_date: "2030-07-01" },
          "End date must be on or after the start date",
        ],
      ],
      `${API}/${earlierRow.id}`,
    );

    // Owner API delete removes the holiday.
    await expectApiDeleteOk(api, `${API}/${laterRow.id}`, "Later Start");
    expect(
      expectJson(await api.get(API), 200, HolidayListEnvelope).holidays.map(
        (row) => row.id,
      ),
    ).toEqual([earlierRow.id]);
  });
});
