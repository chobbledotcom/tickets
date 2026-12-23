import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { EMPTY_CHILD_CHOICES } from "#booking/child-choices.ts";
import { buildTicketListing } from "#booking/model.ts";
import { setGroupPackageMembers } from "#db/groups.ts";
import { holidays } from "#db/holidays.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import {
  parentRequiresChild,
  withActiveListings,
} from "#routes/public/page-listings.ts";
import {
  foldSelectedChildren,
  getTicketContext,
} from "#routes/public/ticket-payment.ts";
import type { TicketCtx } from "#routes/public/types.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createHiddenPackageGroup,
  createTestGroup,
  testBookingGroup,
} from "#test-utils/db-helpers/groups.ts";
import { allDays, createTestListing } from "#test-utils/db-helpers/listings.ts";
import { makeParent } from "#test-utils/parents.ts";
import { withSetting } from "#test-utils/settings.ts";

const ticketListing = async (listingId: number) =>
  buildTicketListing((await getListingWithCount(listingId))!, false, undefined);

const ticketContext = async (listingId: number): Promise<TicketCtx> => {
  const listing = await ticketListing(listingId);
  return {
    ...(await getTicketContext([listing])),
    listings: [listing],
    slugs: [listing.listing.slug],
  };
};

const foldBase = (listingId: number, quantity: number) => ({
  customPrices: new Map<number, number>(),
  date: null,
  dayCount: 1,
  hasCustomisable: false,
  quantities: new Map([[listingId, quantity]]),
});

/** One terms case: what the group has (null means the page has no group at
 * all), what the site has, and which of the two the buyer should be shown. */
type TermsCase = {
  shows: string;
  groupTerms: string | null;
  siteTerms: string;
  expected: string;
};

const TERMS_CASES: TermsCase[] = [
  {
    expected: "Group rules",
    groupTerms: "Group rules",
    shows: "a group's own terms ahead of the site's",
    siteTerms: "Site rules",
  },
  {
    expected: "Site rules",
    groupTerms: "",
    shows: "the site's terms for a group that has none",
    siteTerms: "Site rules",
  },
  {
    expected: "",
    groupTerms: "",
    shows: "no terms when neither the group nor the site has any",
    siteTerms: "",
  },
  {
    expected: "Site rules",
    groupTerms: null,
    shows: "the site's terms on a page with no group",
    siteTerms: "Site rules",
  },
  {
    expected: "",
    groupTerms: null,
    shows: "no terms on a page with neither a group nor site terms",
    siteTerms: "",
  },
];

/** Build the listing (in a group, unless the case has none), set the site
 * terms, and report which terms its ticket page ends up showing. */
const termsShownFor = async (termsCase: TermsCase): Promise<string> => {
  const group =
    termsCase.groupTerms === null
      ? undefined
      : await createTestGroup({
          name: `Group for ${termsCase.shows}`,
          termsAndConditions: termsCase.groupTerms,
        });
  const listing = await createTestListing({
    ...(group ? { groupId: group.id } : {}),
    maxAttendees: 5,
    name: `Listing for ${termsCase.shows}`,
  });

  const ctx = await withSetting(
    { terms_and_conditions: termsCase.siteTerms },
    async () =>
      getTicketContext(
        [await ticketListing(listing.id)],
        group && (await testBookingGroup(group)),
      ),
  );
  return ctx.terms;
};

describeWithEnv("ticket context branches", { db: true }, () => {
  it("loads holidays only for a selected parent that has children", async () => {
    const plain = await createTestListing();
    const { parent, child } = await makeParent();
    const plainCtx = await ticketContext(plain.id);
    const parentCtx = await ticketContext(parent.id);
    using holidayRows = stub(holidays, "getAll", () => Promise.resolve([]));

    await foldSelectedChildren(
      plainCtx,
      EMPTY_CHILD_CHOICES,
      foldBase(plain.id, 1),
    );
    expect(holidayRows.calls).toHaveLength(0);

    await foldSelectedChildren(
      parentCtx,
      EMPTY_CHILD_CHOICES,
      foldBase(parent.id, 0),
    );
    expect(holidayRows.calls).toHaveLength(0);

    await foldSelectedChildren(parentCtx, EMPTY_CHILD_CHOICES, {
      ...foldBase(parent.id, 0),
      quantities: new Map(),
    });
    expect(holidayRows.calls).toHaveLength(0);

    await foldSelectedChildren(
      parentCtx,
      new Map([[parent.id, new Map([[child.id, { quantity: 1 }]])]]),
      foldBase(parent.id, 1),
    );
    expect(holidayRows.calls).toHaveLength(1);
  });

  it("reports whether a listing requires a child", async () => {
    const plain = await createTestListing();
    const { parent } = await makeParent();
    expect(await parentRequiresChild(parent.id)).toBe(true);
    expect(await parentRequiresChild(plain.id)).toBe(false);
  });

  it("loads holidays while building context for a parent with children", async () => {
    const { parent } = await makeParent();
    const listing = await ticketListing(parent.id);
    using holidayRows = stub(holidays, "getAll", () => Promise.resolve([]));

    await getTicketContext([listing]);

    expect(holidayRows.calls).toHaveLength(1);
  });

  it("handles a concealing package member on its own page", async () => {
    const group = await createHiddenPackageGroup("Hidden package");
    const member = await createTestListing({ groupId: group.id });
    await setGroupPackageMembers(group.id, [
      { listingId: member.id, price: null },
    ]);
    let handled = false;

    const response = await withActiveListings([member.slug], () => {
      handled = true;
      return new Response("handled");
    });

    expect(response.status).toBe(200);
    expect(handled).toBe(true);
  });

  it("a visible group page stays visible when its listing is hidden", async () => {
    const group = await createTestGroup({ name: "Visible group" });
    const listing = await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Hidden listing",
    });

    const ctx = await getTicketContext(
      [await ticketListing(listing.id)],
      await testBookingGroup(group),
    );

    expect(ctx.pageHidden).toBe(false);
  });

  it("a daily package parent keeps only dates its daily child can serve", async () => {
    const group = await createTestGroup({ isPackage: true });
    const parent = await createTestListing({
      bookableDays: allDays,
      durationDays: 1,
      groupId: group.id,
      listingType: "daily",
      maximumDaysAfter: 14,
      minimumDaysBefore: 0,
    });
    const child = await createTestListing({
      bookableDays: ["Monday"],
      durationDays: 1,
      listingType: "daily",
      maximumDaysAfter: 14,
      minimumDaysBefore: 0,
    });
    const companion = await createTestListing({ groupId: group.id });
    await listingChildren.setIds(parent.id, [child.id]);
    await setGroupPackageMembers(group.id, [
      { listingId: parent.id, price: null },
      { listingId: companion.id, price: null },
    ]);

    const ctx = await getTicketContext(
      [await ticketListing(parent.id), await ticketListing(companion.id)],
      await testBookingGroup(group),
    );

    expect(ctx.dates.length).toBeGreaterThan(0);
    expect(
      ctx.dates.map((date) => new Date(`${date}T00:00:00Z`).getUTCDay()),
    ).toEqual(ctx.dates.map(() => 1));
  });

  for (const termsCase of TERMS_CASES) {
    it(`shows ${termsCase.shows}`, async () => {
      expect(await termsShownFor(termsCase)).toBe(termsCase.expected);
    });
  }
});
