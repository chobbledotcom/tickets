/**
 * Holidays JSON API: owner CRUD, date-range and shape validation, partial
 * updates, and cookie+CSRF authentication. Role-gate enforcement is covered
 * across all routes by `admin-api-roles.test.ts` (JSON API) and
 * `test/integration/admin-role-matrix.test.ts` (HTML admin routes).
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { formToken, loggedIn } from "#test/blackbox/settings.ts";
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
  it("supports owner JSON CRUD, partial updates, validation, and cookie+CSRF auth", async () => {
    const app = await loggedIn();
    const api = await openApi(app);

    // Empty list, then create out of date order and confirm start_date sorting.
    expect(v.parse(HolidayListEnvelope, (await api.get(API)).body)).toEqual({
      holidays: [],
    });
    const later = await api.post(API, {
      end_date: "2030-03-05",
      name: "Later Start",
      start_date: "  2030-03-02  ",
    });
    expect(later.status).toBe(201);
    const laterRow = v.parse(HolidayEnvelope, later.body).holiday;
    expect(laterRow.start_date).toBe("2030-03-02");

    const earlier = await api.post(API, {
      end_date: "2030-03-04",
      name: "Earlier Start",
      start_date: "2030-03-01",
    });
    expect(earlier.status).toBe(201);
    const earlierRow = v.parse(HolidayEnvelope, earlier.body).holiday;

    const listed = v.parse(HolidayListEnvelope, (await api.get(API)).body);
    expect(listed.holidays.map((row) => row.start_date)).toEqual([
      "2030-03-01",
      "2030-03-02",
    ]);

    // GET by id works with API key and cookie+CSRF session.
    expect(
      v.parse(HolidayEnvelope, (await api.get(`${API}/${earlierRow.id}`)).body)
        .holiday,
    ).toEqual(earlierRow);
    const sessionApi = createSessionApi(
      inProcess,
      app.cookieHeader(),
      await formToken(app),
    );
    const cookieGet = await sessionApi.get(`${API}/${earlierRow.id}`);
    expect(cookieGet.status).toBe(200);
    expect(v.parse(HolidayEnvelope, cookieGet.body).holiday.name).toBe(
      "Earlier Start",
    );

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
    // single-assignment-ignore: the API client sends a DELETE request
    const del = await api.delete(`${API}/${laterRow.id}`, {
      confirm_identifier: "Later Start",
    });
    expect(del.status).toBe(200);
    expect(
      v
        .parse(HolidayListEnvelope, (await api.get(API)).body)
        .holidays.map((row) => row.id),
    ).toEqual([earlierRow.id]);
  });
});
