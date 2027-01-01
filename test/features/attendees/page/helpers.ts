import { attendeePage } from "#features/attendees/page.ts";
import { withAdminRole } from "#test-utils/admin-page-test.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";
import type { AdminLevel } from "#types";

export const OWNER: AdminLevel = "owner";
export const MANAGER: AdminLevel = "manager";

/** One booked attendee to render the page against. */
export const bookAttendee = async (): Promise<number> => {
  const listing = await createTestListing({});
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Ada Lovelace",
    "ada@example.com",
  );
  return attendee.id;
};

export const renderTab = async (
  id: number,
  slug: string,
  adminLevel: AdminLevel = OWNER,
): Promise<Response> =>
  await withTestSession(() =>
    withAdminRole(adminLevel, () => attendeePage.renderPage(id, slug)),
  );

export const tabHtml = async (
  id: number,
  slug: string,
  adminLevel: AdminLevel = OWNER,
): Promise<string> => await (await renderTab(id, slug, adminLevel)).text();
