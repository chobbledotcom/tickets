import { attendeePage } from "#features/attendees/page.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { withAdminRole } from "#test-utils/admin-page-test.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withTestSession } from "#test-utils/session.ts";

const sessionAt = (adminLevel: AuthSession["adminLevel"]): AuthSession => ({
  adminLevel,
  token: "t",
  userId: 1,
  wrappedDataKey: null,
});

export const OWNER = sessionAt("owner");
export const MANAGER = sessionAt("manager");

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
  session: AuthSession = OWNER,
): Promise<Response> =>
  await withTestSession(() =>
    withAdminRole(session.adminLevel, () => attendeePage.renderPage(id, slug)),
  );

export const tabHtml = async (
  id: number,
  slug: string,
  session: AuthSession = OWNER,
): Promise<string> => await (await renderTab(id, slug, session)).text();
