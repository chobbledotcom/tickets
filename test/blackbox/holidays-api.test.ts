/**
 * Holidays JSON API and role gate: owner CRUD, date-range and shape validation,
 * partial updates, cookie+CSRF auth, and manager refusal on both HTML and JSON
 * surfaces using a valid signed CSRF token.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession, loginAsAdmin } from "#test-utils/session.ts";

const PAGE = "/admin/holidays";
const API = "/api/admin/holidays";

const HolidayRow = v.object({
  end_date: v.string(),
  id: v.number(),
  name: v.string(),
  start_date: v.string(),
});
const HolidayEnvelope = v.object({ holiday: HolidayRow });
const HolidayListEnvelope = v.object({ holidays: v.array(HolidayRow) });

/** Send a JSON request with a cookie session (and optional CSRF token). */
const sessionJson = (
  method: string,
  path: string,
  cookie: string,
  options: { body?: unknown; csrfToken?: string } = {},
) =>
  inProcess(
    new Request(`http://localhost${path}`, {
      body: options.body === undefined ? null : JSON.stringify(options.body),
      headers: {
        cookie,
        host: "localhost",
        ...(options.csrfToken ? { "x-csrf-token": options.csrfToken } : {}),
        ...(options.body !== undefined
          ? { "content-type": "application/json" }
          : {}),
      },
      method,
    }),
  );

describeWithEnv("blackbox > holidays api", { db: true }, () => {
  it("supports owner JSON CRUD, partial updates, validation, cookie+CSRF auth, and manager refusal", async () => {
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
    const { cookie, csrfToken } = await loginAsAdmin();
    const cookieGet = await sessionJson(
      "GET",
      `${API}/${earlierRow.id}`,
      cookie,
      { csrfToken },
    );
    expect(cookieGet.status).toBe(200);
    expect(v.parse(HolidayEnvelope, await cookieGet.json()).holiday.name).toBe(
      "Earlier Start",
    );

    // Create validation: missing fields, invalid date shapes, overlong name, bad range.
    const badCreates: [Record<string, unknown>, string][] = [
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
        { end_date: "2026-08-31", name: "Rollover", start_date: "2026-02-30" },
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
    ];
    for (const [body, error] of badCreates) {
      const res = await api.post(API, body);
      expect([res.status, res.body]).toEqual([400, { error }]);
    }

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
    const saved = {
      end_date: "2030-06-30",
      id: earlierRow.id,
      name: "Renamed Only",
      start_date: "2030-06-01",
    };
    expect(v.parse(HolidayEnvelope, redated.body).holiday).toEqual(saved);

    const badUpdates: [Record<string, unknown>, string][] = [
      [{ name: "" }, "name cannot be empty"],
      [{ name: 123 }, "name must be a string"],
      [{ start_date: "2030-02-30" }, "start_date has an invalid value"],
      [{ start_date: 42 }, "start_date has an invalid value"],
      [
        { start_date: "2030-07-01" },
        "End date must be on or after the start date",
      ],
    ];
    for (const [body, error] of badUpdates) {
      const res = await api.put(`${API}/${earlierRow.id}`, body);
      expect([res.status, res.body]).toEqual([400, { error }]);
    }
    expect(
      v.parse(HolidayEnvelope, (await api.get(`${API}/${earlierRow.id}`)).body)
        .holiday,
    ).toEqual(saved);

    // Manager is refused by the role gate (with a valid signed CSRF token) on HTML and JSON.
    const managerCookie = await createTestManagerSession();
    const manager = createApp(inProcess, managerCookie);
    expect((await manager.get(PAGE)).status).toBe(403);
    const managerPagePost = await inProcess(
      new Request(`http://localhost${PAGE}`, {
        body: new URLSearchParams({
          csrfToken,
          endDate: "2027-05-02",
          name: "Manager Page Holiday",
          startDate: "2027-05-01",
        }),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: managerCookie,
          host: "localhost",
          origin: "http://localhost",
        },
        method: "POST",
      }),
    );
    expect(managerPagePost.status).toBe(403);

    const managerApiGet = await sessionJson("GET", API, managerCookie);
    expect([managerApiGet.status, await managerApiGet.json()]).toEqual([
      403,
      { error: "Forbidden" },
    ]);
    const managerApiPost = await sessionJson("POST", API, managerCookie, {
      body: {
        end_date: "2027-05-02",
        name: "Blocked",
        start_date: "2027-05-01",
      },
      csrfToken,
    });
    expect([managerApiPost.status, await managerApiPost.json()]).toEqual([
      403,
      { error: "Forbidden" },
    ]);
    const managerApiDelete = await sessionJson(
      "DELETE",
      `${API}/${laterRow.id}`,
      managerCookie,
      { csrfToken },
    );
    expect([managerApiDelete.status, await managerApiDelete.json()]).toEqual([
      403,
      { error: "Forbidden" },
    ]);
    expect(
      v
        .parse(HolidayListEnvelope, (await api.get(API)).body)
        .holidays.map((row) => row.id),
    ).toEqual([laterRow.id, earlierRow.id]);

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
