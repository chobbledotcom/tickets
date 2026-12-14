/**
 * Holidays HTML surface: owner-only CRUD, field and date-range validation,
 * read-only rendering, delete confirmation, demo-mode name replacement, and
 * active-holiday filtering on the dashboard.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import { DEMO_HOLIDAY_NAMES } from "#shared/demo/samples.ts";
import { requireValue } from "#shared/required-value.ts";
import { todayInTz } from "#shared/timezone.ts";
import type { App } from "#test/blackbox/driver.ts";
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

const PAGE = "/admin/holidays";
const API = "/api/admin/holidays";

const HolidayEnvelope = v.object({
  holiday: v.object({
    end_date: v.string(),
    id: v.number(),
    name: v.string(),
    start_date: v.string(),
  }),
});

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

/** Submit invalid holiday fields and confirm 400 status, error text, and kept values. */
const expectRefusedHolidayForm = async (
  app: App,
  path: string,
  fields: { endDate: string; name: string; startDate: string },
  message: string,
  extra?: string,
) => {
  const bad = await app.submit(path, fields);
  expect(bad.status).toBe(400);
  expect(bad.html).toContain(message);
  if (extra) expect(bad.html).toContain(extra);
  if (fields.name) expect(boxText(bad.html, "name")).toBe(fields.name);
  if (fields.startDate) {
    expect(boxText(bad.html, "startDate")).toBe(fields.startDate);
  }
  if (fields.endDate) {
    expect(boxText(bad.html, "endDate")).toBe(fields.endDate);
  }
};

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

    // Create validation refusals return 400, keep existing rows and typed values, and write nothing.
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
      await expectRefusedHolidayForm(app, PAGE, fields, message, "New Year");
    }
    const afterRefusedCreate = await app.get(PAGE);
    expect(afterRefusedCreate.html).not.toContain("Backwards");
    expect(afterRefusedCreate.html).not.toContain("Keep Me");

    // Unknown tab 404s; /edit hides delete link; field and date-range edit errors keep typed values.
    expect((await app.get(`${PAGE}/${id}/unknown`)).status).toBe(404);
    const editTab = await app.get(`${PAGE}/${id}/edit`);
    expect(editTab.status).toBe(200);
    expect(editTab.html).not.toContain(`${PAGE}/${id}/delete`);

    const editErrors = [
      [
        {
          endDate: "2027-01-01",
          name: "Backwards Edit",
          startDate: "2027-06-01",
        },
        "End date must be on or after the start date",
      ],
      [
        { endDate: "2027-01-05", name: "", startDate: "2027-01-04" },
        "Holiday name is required",
      ],
    ] as const;
    for (const [fields, message] of editErrors) {
      await expectRefusedHolidayForm(
        app,
        `${PAGE}/${id}/edit`,
        fields,
        message,
      );
    }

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
