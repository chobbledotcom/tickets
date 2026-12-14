/**
 * The holidays area: the CRUD routes and the date rule they enforce. The
 * integration suite drives the same routes through the server; this is the
 * mirror the mutation gate runs against holidays.ts.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { DEMO_HOLIDAY_NAMES } from "#shared/demo/samples.ts";
import { holidayRule } from "#shared/records/holidays.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestHoliday } from "#test-utils/db-helpers/holidays.ts";
import { describeDemoNameSaves } from "#test-utils/demo-name-saves.ts";
import { adminFormPost, adminGet, apiRequest } from "#test-utils/session.ts";

describeWithEnv("holidays", { db: true }, () => {
  it("creates a holiday and shows it on the list page", async () => {
    const { response } = await adminFormPost("/admin/holidays", {
      endDate: "2027-01-02",
      name: "New Year",
      startDate: "2027-01-01",
    });

    await expectFlashRedirect("/admin/holidays/1", "Holiday created")(response);
    assertStringIncludes(
      await (await adminGet("/admin/holidays")).text(),
      "New Year",
    );
  });

  it("sends the operator to the holiday's own page after an edit", async () => {
    const holiday = await createTestHoliday({ name: "Rename Me" });

    const { response } = await adminFormPost(
      `/admin/holidays/${holiday.id}/edit`,
      { endDate: "2026-12-26", name: "Renamed", startDate: "2026-12-25" },
    );

    await expectFlashRedirect(
      `/admin/holidays/${holiday.id}`,
      "Holiday updated",
    )(response);
    expect((await records.holidays.find(holiday.id))?.name).toBe("Renamed");
  });

  it("keeps the submitted dates when a save is rejected", async () => {
    const holiday = await createTestHoliday();

    const { response } = await adminFormPost(
      `/admin/holidays/${holiday.id}/edit`,
      { endDate: "2026-01-01", name: "Backwards", startDate: "2026-06-01" },
    );

    expect(response.status).toBe(400);
    assertStringIncludes(await response.text(), "2026-06-01");
  });

  it("deletes a holiday and drops it from the list", async () => {
    const holiday = await createTestHoliday({ name: "Spare Day" });

    const { response } = await adminFormPost(
      `/admin/holidays/${holiday.id}/delete`,
      { confirmIdentifier: "Spare Day" },
    );

    await expectFlashRedirect("/admin/holidays", "Holiday deleted")(response);
    expect(await records.holidays.find(holiday.id)).toBe(null);
  });
});

describeDemoNameSaves({
  createPath: "/admin/holidays",
  edit: async (name) => {
    const holiday = await createTestHoliday({ name: "Before" });
    await adminFormPost(`/admin/holidays/${holiday.id}/edit`, {
      endDate: "2026-12-26",
      name,
      startDate: "2026-12-25",
    });
    return (await records.holidays.find(holiday.id))?.name;
  },
  fields: (name) => ({
    endDate: "2027-01-02",
    name,
    startDate: "2027-01-01",
  }),
  label: "holiday saves in demo mode",
  realName: "Real Day",
  samples: DEMO_HOLIDAY_NAMES,
  table: tables.holidays,
  typedName: "Typed Day",
});

describeWithEnv("the holiday rule", { db: true }, () => {
  const rule = (name: string, start: string, end: string) =>
    holidayRule({
      endDate: parseDateStringOrThrow(end, "the holiday rule end date"),
      name,
      startDate: parseDateStringOrThrow(start, "the holiday rule start date"),
    });

  it("rejects an end date before the start date", async () => {
    const error = await rule("Backwards", "2026-06-01", "2026-01-01");

    expect(error.ok ? null : error.error).toBe(
      "End date must be on or after the start date",
    );
  });

  it("the API refuses a name that the form cannot save, in the form's words", async () => {
    await assertJson(
      apiRequest("/api/admin/holidays", {
        body: {
          end_date: "2027-01-02",
          name: "H".repeat(251),
          start_date: "2027-01-01",
        },
        method: "POST",
      }),
      400,
      (body: { error: string }) => {
        expect(body.error).toBe("Holiday name must be 250 characters or fewer");
      },
    );
  });

  it("accepts a single day, where the two dates are equal", async () => {
    const error = await rule("One day", "2026-06-01", "2026-06-01");

    expect(error.ok).toBe(true);
  });
});
