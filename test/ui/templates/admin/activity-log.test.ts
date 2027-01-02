import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ActivityLogEntry } from "#db/activity-log.ts";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import { ErrorCode, formatErrorMessage } from "#shared/logger/index.ts";
import {
  type ActivityLogRefs,
  ActivityLogTable,
  adminGlobalActivityLogPage,
  RecordActivityPanel,
} from "#templates/admin/activity-log.tsx";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withCsrfRequest } from "#test-utils/csrf-request.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { testWithSetting } from "#test-utils/settings.ts";

/** Empty reference lookups — the global log always takes refs, even when no
 * entry links to an attendee or listing. */
const emptyRefs = (): ActivityLogRefs => ({
  attendees: { kinds: new Map(), names: new Map() },
  listings: new Map(),
});

/** Factory for an activity-log entry with defaults for every stored field. */
const logEntry = (overrides: Partial<ActivityLogEntry>): ActivityLogEntry => ({
  attendeeId: null,
  created: "2024-01-15T10:30:00Z",
  listingId: null,
  message: "System started",
  ...overrides,
});

/** Render the global activity log page with standard test defaults. */
const renderGlobalLog = (
  entries: ActivityLogEntry[] = [],
  truncated: boolean | undefined = false,
  refs: ActivityLogRefs = emptyRefs(),
): string =>
  withOwnerRole(() => adminGlobalActivityLogPage(entries, truncated, refs));

describe("activity log templates", () => {
  testWithSetting(
    "uses compact dates on the attendee overview without changing the log",
    { timezone: "America/New_York" },
    () => {
      const entries = [logEntry({})];
      const panel = ensureAdminSurface("owner", () =>
        RecordActivityPanel({
          allHref: "/admin/attendees/7/activity",
          compactDates: true,
          entries,
          title: "Recent activity",
        }),
      );
      expectIncludesAll(String(panel), [
        "<td>15 Jan 24, 05:30</td>",
        'href="/admin/attendees/7/activity"',
        "View all activity",
      ]);
      const log = ensureAdminSurface("owner", () =>
        String(ActivityLogTable({ entries })),
      );
      expectIncludesAll(log, [
        "<td>2024-01-15 05:30</td>",
        "<th>Time</th>",
        "<th>Activity</th>",
        "System started",
      ]);
      expect(log).not.toContain("View all activity");
    },
  );

  it("hides the owner-only Square settings link inside a manager surface", () => {
    const message = formatErrorMessage({
      code: ErrorCode.SQUARE_SIGNATURE,
      detail: "mismatch",
    });
    const html = ensureAdminSurface("manager", () =>
      String(
        RecordActivityPanel({
          allHref: "/admin/attendees/7/activity",
          entries: [logEntry({ message })],
          title: "Recent activity",
        }),
      ),
    );
    assert(
      !html.includes('href="/admin/settings/payment#settings-square-webhook"'),
    );
    expectIncludesAll(html, ["Re-enter your Square settings", message]);
  });

  it("shows the empty state without a link on the full Activity tab", () => {
    const html = ensureAdminSurface("owner", () =>
      String(ActivityLogTable({ entries: [] })),
    );
    expect(html).toContain("No activity recorded yet");
    expect(html).not.toContain("<a ");
  });

  describe("adminGlobalActivityLogPage", () => {
    it("renders global activity log with entries", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([logEntry({ message: "System started" })]);
        expectIncludesAll(html, ["System started", "Log"]);
      }));

    it("renders empty state when no entries", () =>
      withCsrfRequest(() => {
        assertStringIncludes(renderGlobalLog(), "No activity recorded yet");
      }));

    it("shows truncation message when truncated", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([logEntry({ message: "Action" })], true);
        assertStringIncludes(html, "Showing the most recent 200 entries");
      }));

    it("does not show truncation message when not truncated", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([logEntry({ message: "Action" })], false);
        assert(!html.includes("Showing the most recent 200 entries"));
      }));

    it("prefixes Square signature errors with a link to re-do settings", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([
          logEntry({
            message: formatErrorMessage({
              code: ErrorCode.SQUARE_SIGNATURE,
              detail: "mismatch",
            }),
          }),
        ]);
        expectIncludesAll(html, [
          'href="/admin/settings/payment#settings-square-webhook"',
          "Re-enter your Square settings",
          // The original error message is still shown after the link
          "Square signature verification failed",
        ]);
      }));

    it("puts a space between the Square settings link and the message", () =>
      withCsrfRequest(() => {
        const message = formatErrorMessage({
          code: ErrorCode.SQUARE_SIGNATURE,
          detail: "mismatch",
        });
        assertStringIncludes(
          renderGlobalLog([logEntry({ message })]),
          `</a> ${message}`,
        );
      }));

    it("shows no truncation message when the caller does not say", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog(
          [logEntry({ message: "Action" })],
          undefined,
        );
        assert(!html.includes("Showing the most recent 200 entries"));
      }));

    it("links to the activity log section of the guide", () =>
      withCsrfRequest(() => {
        assertStringIncludes(
          renderGlobalLog(),
          '<a class="guide-link" href="/admin/guide#activity-log">',
        );
      }));

    it("shows the Square settings hint as plain text when a manager views the log", () =>
      withCsrfRequest(() => {
        const message = formatErrorMessage({
          code: ErrorCode.SQUARE_SIGNATURE,
          detail: "mismatch",
        });
        const html = ensureAdminSurface("manager", () =>
          adminGlobalActivityLogPage(
            [logEntry({ message })],
            false,
            emptyRefs(),
          ),
        );
        assert(
          !html.includes(
            'href="/admin/settings/payment#settings-square-webhook"',
          ),
        );
        expectIncludesAll(html, ["Re-enter your Square settings", message]);
      }));

    it("does not add the Square settings link to unrelated messages", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([
          logEntry({ message: "Payment received" }),
        ]);
        assert(!html.includes("Re-enter your Square settings"));
      }));
  });

  describe("adminGlobalActivityLogPage reference columns", () => {
    const refsWith = (
      attendees: [number, string][],
      listings: [number, string][],
    ): ActivityLogRefs => ({
      attendees: {
        kinds: new Map(attendees.map(([id]) => [id, "attendee"])),
        names: new Map(attendees),
      },
      listings: new Map(listings),
    });

    it("renders the Attendee and Listing column headers", () =>
      withCsrfRequest(() => {
        expectIncludesAll(renderGlobalLog(), [
          "<th>Customer</th>",
          "<th>Listing</th>",
          // The empty-state row spans all four columns.
          'colspan="4"',
        ]);
      }));

    it("links an entry to its attendee and listing by name", () =>
      withCsrfRequest(() => {
        const entries = [
          logEntry({
            attendeeId: 7,
            listingId: 3,
            message: "Balance updated",
          }),
        ];
        const refs = refsWith([[7, "Ada Lovelace"]], [[3, "Summer Concert"]]);
        expectIncludesAll(renderGlobalLog(entries, false, refs), [
          '<a href="/admin/attendees/7">Ada Lovelace</a>',
          '<a href="/admin/listing/3">Summer Concert</a>',
        ]);
      }));

    it("escapes attendee names so stored PII cannot inject markup", () =>
      withCsrfRequest(() => {
        const entries = [logEntry({ attendeeId: 7, message: "Note added" })];
        const refs = refsWith([[7, "<script>alert(1)</script>"]], []);
        const html = renderGlobalLog(entries, false, refs);
        assertStringIncludes(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
        assert(!html.includes("<script>alert(1)</script>"));
      }));

    it("leaves both link cells empty when an entry references neither", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([logEntry({ message: "System started" })]);
        // Scoped to the table body: the admin nav itself always carries
        // /admin/attendees and /admin/listing/... links, so a page-wide check
        // would false-positive on those rather than the row's own cells.
        const tbody = html.slice(
          html.indexOf("<tbody>"),
          html.indexOf("</tbody>"),
        );
        assert(!tbody.includes('href="/admin/attendees/'));
        assert(!tbody.includes('href="/admin/listing/'));
        // The two reference columns are still rendered, just empty.
        assertStringIncludes(tbody, "<td></td><td></td>");
      }));

    it("renders no link when the referenced attendee no longer exists", () =>
      withCsrfRequest(() => {
        // Attendee 42 is absent from refs — a deleted attendee keeps its log rows.
        const html = renderGlobalLog([
          logEntry({ attendeeId: 42, message: "Customer deleted" }),
        ]);
        assert(!html.includes('href="/admin/attendees/42"'));
        assertStringIncludes(html, "Customer deleted");
      }));

    // Render the global log with one attendee-referencing entry and return just
    // the table body — the nav always carries /admin links, so a page-wide check
    // would false-positive on those rather than the row's own cell.
    const attendeeRefTbody = (
      attendeeId: number,
      attendees: ActivityLogRefs["attendees"],
    ): string => {
      const html = renderGlobalLog(
        [logEntry({ attendeeId, message: "Note added" })],
        false,
        { attendees, listings: new Map() },
      );
      const tbodyStart = html.indexOf("<tbody>");
      const tbodyEnd = html.indexOf("</tbody>");
      // Fail loudly if the row didn't render — otherwise an empty slice would let
      // the "no link" assertions pass without testing anything.
      expect(tbodyStart).toBeGreaterThanOrEqual(0);
      expect(tbodyEnd).toBeGreaterThan(tbodyStart);
      return html.slice(tbodyStart, tbodyEnd);
    };

    it("renders no attendee link when only the name is loaded (kind missing)", () =>
      withCsrfRequest(() => {
        const tbody = attendeeRefTbody(8, {
          kinds: new Map(),
          names: new Map([[8, "Grace Hopper"]]),
        });
        assert(!tbody.includes('href="/admin/attendees/8"'));
        assert(!tbody.includes("Grace Hopper"));
      }));

    it("renders no attendee link when only the kind is loaded (name missing)", () =>
      withCsrfRequest(() => {
        const tbody = attendeeRefTbody(9, {
          kinds: new Map([[9, "attendee"]]),
          names: new Map(),
        });
        assert(!tbody.includes('href="/admin/attendees/9"'));
      }));

    it("renders no link when the referenced listing no longer exists", () =>
      withCsrfRequest(() => {
        const html = renderGlobalLog([
          logEntry({ listingId: 99, message: "Listing deleted" }),
        ]);
        assert(!html.includes('href="/admin/listing/99"'));
        assertStringIncludes(html, "Listing deleted");
      }));
  });

  describe("activity log reference columns are global-only", () => {
    it("the per-listing log omits the Attendee and Listing columns", () =>
      withCsrfRequest(() => {
        const listing = testListingWithCount();
        const entries = [
          logEntry({
            attendeeId: 7,
            listingId: listing.id,
            message: "Ticket reserved",
          }),
        ];
        const html = ensureAdminSurface("owner", () =>
          String(ActivityLogTable({ entries })),
        );
        assertStringIncludes(html, "Ticket reserved");
        assert(!html.includes("<th>Attendee</th>"));
        assert(!html.includes('href="/admin/attendees/7"'));
      }));
  });
});
