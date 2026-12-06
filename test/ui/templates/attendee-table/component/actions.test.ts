import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getCurrentCsrfToken } from "#shared/csrf.ts";
import {
  attendeeTableSuite,
  makeOpts,
  makeRow,
  render,
  zaraAliceRows,
} from "#test/ui/templates/attendee-table/shared.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasInputWithValue } from "#test-utils/csrf.ts";
import { testAttendee } from "#test-utils/factories.ts";

attendeeTableSuite(() => {
  describe("check-in button", () => {
    it("shows Check in for an unchecked attendee", () => {
      const attendee = testAttendee({ checked_in: 0 });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      expectIncludesAll(html, ["Check in", 'class="link-button checkin"']);
    });

    it("shows Check out for a checked-in attendee", () => {
      const attendee = testAttendee({ checked_in: 1 });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      expectIncludesAll(html, ["Check out", 'class="link-button checkout"']);
    });

    it("includes the current CSRF token", () => {
      expect(
        hasInputWithValue(
          render(makeOpts()),
          "csrfToken",
          getCurrentCsrfToken(),
        ),
      ).toBe(true);
    });

    it("acts on the row's own listing", () => {
      const rows = [makeRow({ listings: [{ id: 42, name: "Test Listing" }] })];
      assertStringIncludes(
        render(makeOpts({ rows })),
        "/admin/listing/42/attendee/1/checkin",
      );
    });

    it("rejects a check-in row without a listing", () => {
      expect(() =>
        render(
          makeOpts({
            rows: [makeRow({ listings: [] })],
          }),
        ),
      ).toThrow("Attendee 1 has no listing");
    });

    it("includes activeFilter as return_filter", () => {
      const html = render(makeOpts({ activeFilter: "in" }));
      expect(hasInputWithValue(html, "returnFilter", "in")).toBe(true);
    });

    it("includes return_url when provided", () => {
      const html = render(makeOpts({ returnUrl: "/checkin/abc" }));
      expect(hasInputWithValue(html, "returnUrl", "/checkin/abc")).toBe(true);
    });

    it("omits return_url when not provided", () => {
      assert(!render(makeOpts()).includes('name="returnUrl"'));
    });
  });

  describe("row state", () => {
    it("does not render moved refund or delete actions", () => {
      const attendee = testAttendee({ payment_id: "pay_123" });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      assert(!html.includes("/refund"));
      assert(!html.includes("/delete"));
    });

    it("shows Refunded for a refunded attendee", () => {
      const attendee = testAttendee({ refunded: true });
      assertStringIncludes(
        render(makeOpts({ rows: [makeRow({ attendee })] })),
        '<span class="badge-alert">Refunded</span>',
      );
    });

    it("marks servicing attendee rows", () => {
      const attendee = testAttendee({ kind: "servicing" });
      assertStringIncludes(
        render(makeOpts({ rows: [makeRow({ attendee })] })),
        '<tr class="servicing-event" data-servicing="true">',
      );
    });

    it("does not show check-in actions for a refunded attendee", () => {
      const attendee = testAttendee({ refunded: true });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      assert(!html.includes("Check in"));
      assert(!html.includes("Check out"));
    });

    it("shows Check in for a non-refunded attendee", () => {
      const attendee = testAttendee({ refunded: false });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      assertStringIncludes(html, "Check in");
      assert(!html.includes("Refunded"));
    });

    it("shows No quantity instead of live actions and ticket link", () => {
      const attendee = testAttendee({
        quantity: 0,
        ticket_token: "ghost-token",
      });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      assertStringIncludes(html, "No quantity");
      assert(!html.includes("/attendee/1/checkin"));
      assert(!html.includes("/t/ghost-token"));
    });
  });

  describe("empty state", () => {
    it("shows the default empty message", () => {
      assertStringIncludes(render(makeOpts({ rows: [] })), "No customers yet");
    });

    it("shows a custom empty message", () => {
      assertStringIncludes(
        render(makeOpts({ emptyMessage: "Select a date", rows: [] })),
        "Select a date",
      );
    });

    it("uses the minimal column count", () => {
      const html = render(
        makeOpts({ rows: [], showDate: false, showListing: false }),
      );
      assertStringIncludes(html, 'colspan="5"');
    });

    it("counts optional visible columns", () => {
      const html = render(
        makeOpts({ rows: [], showDate: true, showListing: true }),
      );
      assertStringIncludes(html, 'colspan="7"');
    });
  });

  describe("showCheckin option", () => {
    it("hides check-in when false", () => {
      assert(!render(makeOpts({ showCheckin: false })).includes("Check in"));
    });

    it("retains data columns when false", () => {
      const html = render(makeOpts({ showCheckin: false }));
      expectIncludesAll(html, ["John Doe", "test-token-1"]);
    });

    it("shows check-in by default", () => {
      assertStringIncludes(render(makeOpts()), "Check in");
    });

    it("drops the status column from empty colspan when false", () => {
      const html = render(makeOpts({ rows: [], showCheckin: false }));
      assertStringIncludes(html, 'colspan="4"');
    });
  });

  describe("presorted option", () => {
    it("preserves row order when true", () => {
      const html = render(
        makeOpts({ presorted: true, rows: zaraAliceRows(), showListing: true }),
      );
      expect(html.indexOf("Zara")).toBeLessThan(html.indexOf("Alice"));
    });

    it("sorts rows by default", () => {
      const html = render(
        makeOpts({ rows: zaraAliceRows(), showListing: true }),
      );
      expect(html.indexOf("Alice")).toBeLessThan(html.indexOf("Zara"));
    });
  });
});
