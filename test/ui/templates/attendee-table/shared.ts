import { beforeAll, describe } from "@std/testing/bdd";
import type { AttendeeTableRow } from "#shared/attendee-table-rows.ts";
import { AttendeeTable } from "#templates/attendee-table/component.tsx";
import type { AttendeeTableOptions } from "#templates/attendee-table/types.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { testAttendee } from "#test-utils/factories.ts";
import type { Attendee } from "#types";

export const ALLOWED_DOMAIN = "example.com";

/** A table row whose line is its whole booking, unless `booking` says more. */
export const makeRow = (
  overrides: Partial<Omit<AttendeeTableRow, "attendee">> & {
    attendee?: Attendee;
  } = {},
): AttendeeTableRow => {
  const attendee = overrides.attendee ?? testAttendee();
  return {
    attendee,
    booking: { checked_in: attendee.checked_in, quantity: attendee.quantity },
    line: attendee,
    listings: [{ id: 1, name: "Test Listing" }],
    ...overrides,
  };
};

export const namedListingRow = (
  name: string,
  attendee = testAttendee(),
): AttendeeTableRow => makeRow({ attendee, listings: [{ id: 1, name }] });

export const makeOpts = (
  overrides: Partial<AttendeeTableOptions> = {},
): AttendeeTableOptions => ({
  allowedDomain: ALLOWED_DOMAIN,
  rows: [makeRow()],
  showDate: false,
  showListing: false,
  surface: surfaceCtx("owner", false, "servicing"),
  ...overrides,
});

export const zaraAliceRows = (): AttendeeTableRow[] => [
  namedListingRow("B Listing", testAttendee({ id: 1, name: "Zara" })),
  namedListingRow("A Listing", testAttendee({ id: 2, name: "Alice" })),
];

/** Render the attendee table to an HTML string for assertion. The renderer
 *  returns `JSX.Element` (SafeHtml) at runtime; tests want a plain string for
 *  `matchAll`/`indexOf`. */
export const render = (opts: AttendeeTableOptions): string =>
  String(AttendeeTable(opts));

export const attendeeTableSuite = (defineTests: () => void): void => {
  describe("AttendeeTable", () => {
    beforeAll(setupAdminPageTest);
    defineTests();
  });
};
