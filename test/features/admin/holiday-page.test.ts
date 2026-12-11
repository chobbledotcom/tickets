/**
 * The holiday record page: the owner-only Edit and Actions surface under
 * /admin/holidays/:id. The mutation handlers live in holidays.ts, so these ask
 * what the page shows and what a rejected save keeps.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { holidayPage } from "#routes/admin/settings/holiday-page.ts";
import { FormParams } from "#shared/form-data.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestHoliday } from "#test-utils/db-helpers/holidays.ts";
import { adminGet, getTestAuthSession } from "#test-utils/session.ts";

describeWithEnv("the holiday page", { db: true }, () => {
  it("opens on the edit form for the holiday named in the path", async () => {
    const holiday = await createTestHoliday({ name: "Bank Holiday" });

    const response = await adminGet(`/admin/holidays/${holiday.id}`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      `action="/admin/holidays/${holiday.id}/edit"`,
      "Bank Holiday",
    ]);
  });

  it("marks Settings without opening the Holidays Add link", async () => {
    const holiday = await createTestHoliday();

    const html = await (await adminGet(`/admin/holidays/${holiday.id}`)).text();

    assertStringIncludes(html, '<a class="active" href="/admin/settings">');
    expect(html).not.toContain('href="/admin/holidays/new"');
  });

  it("offers deleting the holiday on its actions tab", async () => {
    const holiday = await createTestHoliday();

    const response = await adminGet(`/admin/holidays/${holiday.id}/actions`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expectIncludesAll(html, [
      `href="/admin/holidays/${holiday.id}/delete"`,
      "Delete holiday",
    ]);
  });

  it("keeps a rejected save's dates and says why it was rejected", async () => {
    const holiday = await createTestHoliday();

    const response = await holidayPage.renderEditError(
      holiday.id,
      await getTestAuthSession(),
      new FormParams({ endDate: "2026-01-01", startDate: "2026-06-01" }),
      "End date is before the start date",
    );
    const html = await response.text();

    expect(response.status).toBe(400);
    expectIncludesAll(html, [
      "2026-06-01",
      "End date is before the start date",
    ]);
  });
});
