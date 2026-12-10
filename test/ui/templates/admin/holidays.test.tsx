import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { Holiday } from "#db/holidays.ts";
import {
  HolidayEditPanel,
  holidayDeletePage,
  holidayPages,
} from "#templates/admin/holidays.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";

const holiday: Holiday = {
  endDate: "2026-12-26",
  id: 42,
  name: "Christmas",
  startDate: "2026-12-25",
};

describe("holiday templates", () => {
  beforeAll(setupAdminPageTest);

  describe("holidayPages.listPage (inline create form)", () => {
    it("opens with the create form and guide, with no Add link", () => {
      const html = holidayPages.listPage([holiday], OWNER_SESSION);
      expectIncludesAll(html, [
        'action="/admin/holidays"',
        "Add holiday",
        "Create holiday",
        'name="name"',
        'name="startDate"',
        'name="endDate"',
        'href="/admin/guide#holidays"',
      ]);
      assert(!html.includes('href="/admin/holidays/new"'));
    });

    it("renders the table below the create form", () => {
      const html = holidayPages.listPage([holiday], OWNER_SESSION);
      expectIncludesAll(html, [
        '<a class="active" href="/admin/settings?theme=bookings">Logistics</a>',
        '<a aria-current="page" class="active" href="/admin/holidays">',
        'href="/admin/holidays/42"',
        "Christmas",
        "2026-12-25",
        "2026-12-26",
      ]);
      assert(
        html.indexOf('action="/admin/holidays"') <
          html.indexOf('href="/admin/holidays/42"'),
      );
    });

    it("renders the empty state below the form when there are no holidays", () => {
      const html = holidayPages.listPage([], OWNER_SESSION);
      assertStringIncludes(html, "No holidays configured");
      assert(!html.includes('href="/admin/holidays/42"'));
    });

    it("renders the success flash when a success message is passed", () => {
      const html = holidayPages.listPage([], OWNER_SESSION, "Holiday deleted");
      assertStringIncludes(html, "Holiday deleted");
    });

    it("shows holiday data without write controls in read-only mode", () => {
      using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const html = holidayPages.listPage([holiday], OWNER_SESSION);
      assertStringIncludes(html, "Christmas");
      assert(!html.includes('href="/admin/holidays/new"'));
      assert(!html.includes('href="/admin/holidays/42"'));
      assert(!html.includes('action="/admin/holidays"'));
    });

    it("renders the error flash when an error is passed", () => {
      const html = holidayPages.listPage(
        [],
        OWNER_SESSION,
        undefined,
        "Start date is required",
      );
      assertStringIncludes(html, "Start date is required");
    });
  });

  describe("HolidayEditPanel", () => {
    it("renders the edit form with prefilled values", () => {
      const html = String(HolidayEditPanel({ holiday }));
      expectIncludesAll(html, [
        'action="/admin/holidays/42/edit"',
        "Christmas",
        "2026-12-25",
        "Save Changes",
      ]);
    });

    it("renders a submitted error and values", () => {
      const html = String(
        HolidayEditPanel({
          error: "Date error",
          holiday,
          values: {
            endDate: "2027-01-02",
            name: "Winter break",
            startDate: "2027-01-01",
          },
        }),
      );
      expectIncludesAll(html, [
        "Date error",
        "Winter break",
        "2027-01-01",
        "2027-01-02",
      ]);
    });
  });

  describe("holidayDeletePage (delete table confirmation)", () => {
    it("renders the type-the-name form, its dates, and the error flash", () => {
      const html = holidayDeletePage(
        holiday,
        OWNER_SESSION,
        "Holiday name does not match",
      );
      expectIncludesAll(html, [
        'action="/admin/holidays/42/delete"',
        'name="confirmIdentifier"',
        "the holiday <strong>Christmas</strong> (2026-12-25 to 2026-12-26)?",
        "Delete holiday",
        "Holiday name does not match",
      ]);
      assert(!html.includes('<button class="danger"'));
    });
  });
});
