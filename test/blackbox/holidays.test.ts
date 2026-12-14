/**
 * Holidays: owner-only HTML pages and JSON API CRUD, date-range validation,
 * demo-mode name replacement, read-only rendering, and active-holiday filtering
 * on the dashboard.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { DEMO_HOLIDAY_NAMES } from "#shared/demo/samples.ts";
import { requireValue } from "#shared/required-value.ts";
import { todayInTz } from "#shared/timezone.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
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

/** Create a holiday through the admin form and return its id and landed page. */
const createHolidayForm = async (
  app: App,
  fields: { endDate: string; name: string; startDate: string },
) => {
  const sent = await app.submit(PAGE, fields);
  const landed = await followed(app, sent);
  const id = Number(
    requireValue(
      /\/admin\/holidays\/(\d+)/.exec(redirectOf(sent)),
      "holiday create redirect id",
    )[1],
  );
  return { id, landed };
};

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

describeWithEnv("blackbox > holidays", { db: true }, () => {
  it("runs the full owner HTML lifecycle, validation, read-only view, and delete confirmation", async () => {
    const app = await loggedIn();

    const empty = await app.get(PAGE);
    expect(empty.status).toBe(200);
    expectIncludesAll(empty.html, [
      '<a class="active" href="/admin/settings">Settings</a>',
      '<a class="active" href="/admin/holidays">Holidays</a>',
      'action="/admin/holidays"',
      "Add holiday",
      "Holiday name",
      'placeholder="Bank holiday"',
      "Start date",
      "End date",
      "Must be on or after the start date",
      "Create holiday",
      "/icons.svg#plus",
      'href="/admin/guide#holidays"',
      "No holidays configured",
    ]);
    expect(empty.html).not.toContain('href="/admin/holidays/new"');
    for (const field of ["name", "startDate", "endDate"]) {
      expect(boxText(empty.html, field)).toBe("");
    }

    // Single-day create succeeds (start === end) and lands on the entity page.
    const { id, landed } = await createHolidayForm(app, {
      endDate: "2027-01-01",
      name: "New Year",
      startDate: "2027-01-01",
    });
    expectIncludesAll(landed.html, [
      "Holiday created",
      `action="/admin/holidays/${id}/edit"`,
      '<a class="active" href="/admin/settings">',
      "New Year",
      "Save Changes",
    ]);
    expect(landed.html).not.toContain('href="/admin/holidays/new"');
    expect(boxText(landed.html, "name")).toBe("New Year");
    expect(boxText(landed.html, "startDate")).toBe("2027-01-01");
    expect(boxText(landed.html, "endDate")).toBe("2027-01-01");

    // List page renders the table below the create form with column headers.
    const listed = await app.get(PAGE);
    expectIncludesAll(listed.html, [
      "<th>Name</th>",
      "<th>Start date</th>",
      "<th>End date</th>",
      `href="/admin/holidays/${id}"`,
      "New Year",
      "2027-01-01",
    ]);
    expect(listed.html.indexOf('action="/admin/holidays"')).toBeLessThan(
      listed.html.indexOf(`href="/admin/holidays/${id}"`),
    );

    // Create validation refusals return 400, keep existing rows and typed values.
    const createErrors = [
      [
        { endDate: "2027-01-02", name: "", startDate: "2027-01-01" },
        "Holiday name is required",
      ],
      [
        { endDate: "2027-01-02", name: "Keep Me", startDate: "" },
        "Start date is required",
      ],
      [
        { endDate: "", name: "Keep Me", startDate: "2027-01-01" },
        "End date is required",
      ],
      [
        { endDate: "2027-01-02", name: "Keep Me", startDate: "not-a-date" },
        "valid date",
      ],
      [
        { endDate: "2027-01-01", name: "Backwards", startDate: "2027-01-02" },
        "End date must be on or after the start date",
      ],
    ] as const;
    for (const [fields, message] of createErrors) {
      const bad = await app.submit(PAGE, fields);
      expect(bad.status).toBe(400);
      expectIncludesAll(bad.html, [message, "New Year"]);
      if (fields.name) expect(boxText(bad.html, "name")).toBe(fields.name);
      if (fields.startDate) {
        expect(boxText(bad.html, "startDate")).toBe(fields.startDate);
      }
      if (fields.endDate) {
        expect(boxText(bad.html, "endDate")).toBe(fields.endDate);
      }
    }

    // Unknown tab 404s; /edit hides delete link; invalid edit keeps typed dates.
    expect((await app.get(`${PAGE}/${id}/unknown`)).status).toBe(404);
    const editTab = await app.get(`${PAGE}/${id}/edit`);
    expect(editTab.status).toBe(200);
    expect(editTab.html).not.toContain(`${PAGE}/${id}/delete`);

    const badEdit = await app.submit(`${PAGE}/${id}/edit`, {
      endDate: "2027-01-01",
      name: "Backwards Edit",
      startDate: "2027-06-01",
    });
    expect(badEdit.status).toBe(400);
    expectIncludesAll(badEdit.html, [
      "End date must be on or after the start date",
      "Backwards Edit",
    ]);
    expect(boxText(badEdit.html, "startDate")).toBe("2027-06-01");
    expect(boxText(badEdit.html, "endDate")).toBe("2027-01-01");

    // Valid edit saves and flashes on the holiday page.
    const edited = await followed(
      app,
      await app.submit(`${PAGE}/${id}/edit`, {
        endDate: "2027-01-03",
        name: "Winter Break",
        startDate: "2027-01-01",
      }),
    );
    expectIncludesAll(edited.html, ["Holiday updated", "Winter Break"]);
    expect(boxText(edited.html, "endDate")).toBe("2027-01-03");

    // Read-only mode shows the holiday row without write controls or edit links.
    {
      using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const roPage = await app.get(PAGE);
      expect(roPage.html).toContain("Winter Break");
      expect(roPage.html).not.toContain('action="/admin/holidays"');
      expect(roPage.html).not.toContain(`href="/admin/holidays/${id}"`);
    }

    // Actions tab links to delete confirmation; wrong name fails; case-insensitive succeeds.
    const actions = await app.get(`${PAGE}/${id}/actions`);
    expect(actions.status).toBe(200);
    expectIncludesAll(actions.html, [
      `href="/admin/holidays/${id}/delete"`,
      "Delete holiday",
    ]);

    const deletePage = await app.get(`${PAGE}/${id}/delete`);
    expectIncludesAll(deletePage.html, [
      `action="/admin/holidays/${id}/delete"`,
      'name="confirmIdentifier"',
      "the holiday <strong>Winter Break</strong> (2027-01-01 to 2027-01-03)?",
      "Delete holiday",
    ]);
    expect(deletePage.html).not.toContain('<button class="danger"');

    const wrongConfirm = await followed(
      app,
      await app.submit(`${PAGE}/${id}/delete`, { confirmIdentifier: "Wrong" }),
    );
    expect(wrongConfirm.html).toContain("Holiday name does not match");

    const deleted = await followed(
      app,
      await app.submit(`${PAGE}/${id}/delete`, {
        confirmIdentifier: "winter break",
      }),
    );
    expectIncludesAll(deleted.html, [
      "Holiday deleted",
      "No holidays configured",
    ]);

    const log = await activityLog(app);
    expectIncludesAll(log, [
      "Holiday 'New Year' created",
      "Holiday 'Winter Break' updated",
      "Holiday 'Winter Break' deleted",
    ]);
  });

  it("supports the owner JSON API, partial updates, validation, cookie+CSRF auth, and manager refusal", async () => {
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
      {
        csrfToken,
      },
    );
    expect(cookieGet.status).toBe(200);
    expect(v.parse(HolidayEnvelope, await cookieGet.json()).holiday.name).toBe(
      "Earlier Start",
    );

    // Create validation: missing fields, invalid dates, overlong name, bad range.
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
    expect(v.parse(HolidayEnvelope, redated.body).holiday).toEqual({
      end_date: "2030-06-30",
      id: earlierRow.id,
      name: "Renamed Only",
      start_date: "2030-06-01",
    });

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

    // Manager is refused on both HTML and JSON API surfaces.
    const managerCookie = await createTestManagerSession();
    const manager = createApp(inProcess, managerCookie);
    expect((await manager.get(PAGE)).status).toBe(403);
    expect((await sessionJson("GET", API, managerCookie)).status).toBe(403);
    expect(
      (
        await sessionJson("POST", API, managerCookie, {
          body: {
            end_date: "2027-05-02",
            name: "Blocked",
            start_date: "2027-05-01",
          },
          csrfToken: "mgr-csrf",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await sessionJson("DELETE", `${API}/${laterRow.id}`, managerCookie, {
          csrfToken: "mgr-csrf",
        })
      ).status,
    ).toBe(403);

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

  it("replaces typed names in demo mode and shows only active holidays on the dashboard", async () => {
    const app = await loggedIn();
    const api = await openApi(app);

    // Demo mode replaces typed names on create and edit; normal mode preserves them.
    setDemoModeForTest(true);
    try {
      const { id } = await createHolidayForm(app, {
        endDate: "2099-02-02",
        name: "Typed Create",
        startDate: "2099-02-01",
      });
      const created = v.parse(
        HolidayEnvelope,
        (await api.get(`${API}/${id}`)).body,
      ).holiday;
      expect(DEMO_HOLIDAY_NAMES).toContain(created.name);
      expect(created.name).not.toBe("Typed Create");

      await app.submit(`${PAGE}/${id}/edit`, {
        endDate: "2099-02-02",
        name: "Typed Edit",
        startDate: "2099-02-01",
      });
      const edited = v.parse(
        HolidayEnvelope,
        (await api.get(`${API}/${id}`)).body,
      ).holiday;
      expect(DEMO_HOLIDAY_NAMES).toContain(edited.name);
      expect(edited.name).not.toBe("Typed Edit");
    } finally {
      setDemoModeForTest(false);
    }

    // Active holidays on the dashboard include today (endDate >= today) and future, never past.
    const today = todayInTz("UTC");
    for (const body of [
      { end_date: "2020-01-01", name: "Past Break", start_date: "2020-01-01" },
      { end_date: today, name: "Final Day Break", start_date: today },
      {
        end_date: "2099-06-02",
        name: "Future Break",
        start_date: "2099-06-01",
      },
    ]) {
      expect((await api.post(API, body)).status).toBe(201);
    }

    const dashboard = await app.get("/admin");
    expect(dashboard.status).toBe(200);
    expectIncludesAll(dashboard.html, ["Final Day Break", "Future Break"]);
    expect(dashboard.html).not.toContain("Past Break");
  });
});
