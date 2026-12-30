import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { execute } from "#db/client.ts";
import { readPart } from "#db/fill-together.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { publicMenu, publicNavModel } from "#features/public/site-nav.ts";
import { addPageItem } from "#features/site-pages/items-db.ts";
import { sitePageItemTargets } from "#features/site-pages/target.ts";
import type {
  NavModel,
  NavNode,
  TargetKey,
} from "#features/site-pages/types.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createGroupWithListings,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { expectOneListingRead } from "#test-utils/public/page-reads.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { testWithSetting } from "#test-utils/settings.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

const addPage = async (name: string, slug: string, sortOrder: number) =>
  records.site_pages.insert({
    name,
    slug,
    slugIndex: await hmacHash(slug),
    sortOrder,
  });

const menu = () => readPart(publicMenu(null));

const targetKey = (type: "group" | "listing", id: number): TargetKey =>
  sitePageItemTargets.key(sitePageItemTargets.of(type)(id));

/** Every node the model carries, on the root row or in any submenu level. */
const nodesOf = (model: NavModel): NavNode[] => [
  ...model.rootPageNodes,
  ...model.submenuLevels.flatMap((level) => level.nodes),
  ...model.currentChildren,
];

/** The nav key that names one site page. */
const pageKey = (pageId: number): TargetKey =>
  sitePageItemTargets.key(sitePageItemTargets.of("page")(pageId));

/** The labels the nav shows at its top level. */
const rootLabels = (model: NavModel): string[] =>
  model.rootPageNodes.map((node) => node.label);

/** Assert the nav shows `label` as its only current child, live or not. */
const expectOnlyChild = (
  model: NavModel,
  label: string,
  live: boolean,
): void => {
  expect(model.currentChildren.map((node) => node.label)).toEqual([label]);
  expect(model.currentChildren[0]?.live).toBe(live);
};

/** A listing the page shows but cannot link to, and what took its link away. */
const unlinkedChildCases = [
  {
    change: (listingId: number) =>
      execute(sql`UPDATE listings SET active = 0 WHERE id = ${listingId}`),
    label: "Off sale",
    name: "keeps an inactive listing in the nav but not as a link",
  },
  {
    change: async (listingId: number) => {
      const parent = await createTestListing({ name: "Parent" });
      await listingChildren.setIds(parent.id, [listingId]);
    },
    label: "Required child",
    name: "keeps a required child in the nav but not as a link",
  },
];

/** Put one listing on a page and read the nav as that page. `change` runs
 *  after the listing is placed, so a test can alter it first. */
const navShowingListing = async (
  listingName: string,
  change: (listingId: number) => Promise<unknown> = () => Promise.resolve(),
) => {
  const page = await addPage("Things", "things", 1);
  const listing = await createTestListing({ name: listingName });
  await addPageItem(page.id, "listing", listing.id);
  await change(listing.id);
  return {
    listing,
    model: await publicNavModel(pageKey(page.id)),
  };
};

describeWithEnv("public site nav", { db: true, triggers: true }, () => {
  it("lists the site's pages in their chosen order", async () => {
    await addPage("Second", "second", 2);
    await addPage("First", "first", 1);

    const model = await publicNavModel(null);

    expect(rootLabels(model)).toEqual(["First", "Second"]);
  });

  testWithSetting(
    "carries the settings flags and whether any news exists",
    { order_enabled: true, terms_and_conditions: "Some terms" },
    async () => {
      const before = await menu();
      expect(before).toMatchObject({ hasNews: false, hasTerms: true });
      expect(before.hasOrder).toBe(true);

      await createTestNewsPost("Launch day");

      expect((await menu()).hasNews).toBe(true);
    },
  );

  it("builds the whole nav from a single round trip", async () => {
    await addPage("About", "about", 1);

    const calls = await withRequestContext(() =>
      // The three little tables the nav needs are read together, and nothing
      // it does afterwards goes back for more.
      countDatabaseCalls(1, menu),
    );

    expect(calls).toBe(1);
  });

  it("does not classify listings when the current page has none", async () => {
    const page = await addPage("About", "about", 1);
    const current = pageKey(page.id);

    const calls = await withRequestContext(() =>
      // One batched forest read answers everything: with no leaf on the page,
      // the resolution reads no listings and no groups.
      countDatabaseCalls(1, () => publicNavModel(current)),
    );

    expect(calls).toBe(1);
  });

  it("resolves a page's listing item to a live link", async () => {
    const { listing, model } = await navShowingListing("Live listing");

    expectOnlyChild(model, "Live listing", true);
    expect(model.currentChildren[0]?.href).toBe(`/ticket/${listing.slug}`);
  });

  it("skips a dangling listing edge without failing", async () => {
    const page = await addPage("Dangling", "dangling", 1);
    await addPageItem(page.id, "listing", 999_999);

    const model = await publicNavModel(pageKey(page.id));

    expect(model.currentChildren).toEqual([]);
  });

  for (const unlinked of unlinkedChildCases) {
    it(unlinked.name, async () => {
      const { model } = await navShowingListing(
        unlinked.label,
        unlinked.change,
      );

      expectOnlyChild(model, unlinked.label, false);
    });
  }

  it("leaves a hidden page out of the menus", async () => {
    await createTestSitePage("public-page", { name: "Public Page" });
    const hidden = await createTestSitePage("secret-page", {
      hidden: true,
      name: "Secret Page",
    });

    const model = await publicNavModel(null);

    expect(model.rootPageNodes.map((node) => node.label)).toEqual([
      "Public Page",
    ]);
    // Reading the nav as the hidden page itself highlights nothing: it is
    // not a menu entry anywhere.
    const secret = sitePageItemTargets.key(
      sitePageItemTargets.of("page")(hidden.id),
    );
    expect(
      (await publicNavModel(secret)).rootPageNodes.some((node) => node.active),
    ).toBe(false);
  });

  it("promotes a visible child of a hidden page to the top level", async () => {
    const parent = await createTestSitePage("hidden-parent", {
      hidden: true,
      name: "Hidden Parent",
    });
    const child = await createTestSitePage("child-page", {
      name: "Child Page",
    });
    await addPageItem(parent.id, "page", child.id);

    const model = await publicNavModel(null);

    expect(model.rootPageNodes.map((node) => node.label)).toEqual([
      "Child Page",
    ]);
    // The child's own page still anchors its nav, now as a top-level root.
    const current = sitePageItemTargets.key(
      sitePageItemTargets.of("page")(child.id),
    );
    expect(
      (await publicNavModel(current)).rootPageNodes.find((node) => node.active)
        ?.href,
    ).toBe(`/page/${child.slug}`);
  });

  it("resolves the chain's leaves and pays nothing for the leaves off it", async () => {
    const things = await addPage("Things", "things", 1);
    const other = await addPage("Other", "other", 2);
    const onChain = await createTestListing({ name: "On chain" });
    const besideIt = await createTestListing({ name: "Beside it" });
    const offChain = await createTestListing({ name: "Off chain" });
    const { group } = await createGroupWithListings("Elsewhere group", [
      "Member",
    ]);
    await addPageItem(things.id, "listing", onChain.id);
    await addPageItem(things.id, "listing", besideIt.id);
    const current = targetKey("listing", onChain.id);

    const withoutOffChainLeaves = await withRequestContext(() =>
      countDatabaseCalls(50, () => publicNavModel(current)),
    );
    await addPageItem(other.id, "listing", offChain.id);
    await addPageItem(other.id, "group", group.id);
    const withOffChainLeaves = await withRequestContext(() =>
      countDatabaseCalls(50, () => publicNavModel(current)),
    );

    // The far page's listing and its group cost the chain's nav nothing: no
    // off-chain leaf is resolved, so no group row is read either.
    expect(withOffChainLeaves).toBe(withoutOffChainLeaves);

    const model = await withRequestContext(() => publicNavModel(current));
    // The chain keeps its own complete list...
    expect(
      model.submenuLevels.map((level) => level.nodes.map((node) => node.label)),
    ).toEqual([["On chain", "Beside it"]]);
    // ...and carries nothing from the page the visitor is not on.
    assert(
      !nodesOf(model)
        .map((node) => node.label)
        .includes("Off chain"),
    );
    assert(
      !nodesOf(model)
        .map((node) => node.href)
        .includes(`/ticket/${group.slug}`),
    );
  });

  it("reads a shared listing once for its own link, group and package", async () => {
    const page = await addPage("What's on", "whats-on", 1);
    const group = await createTestGroup({
      hidden: true,
      name: "Weekend",
      showHiddenListings: false,
    });
    const pkg = await createTestGroup({ isPackage: true, name: "Both days" });
    const member = await createTestListing({
      groupIds: [group.id, pkg.id],
      hidden: true,
      name: "Camping",
    });
    await addPageItem(page.id, "listing", member.id);
    await addPageItem(page.id, "group", group.id);
    await addPageItem(page.id, "group", pkg.id);
    const read = () =>
      withRequestContext(() => publicNavModel(pageKey(page.id)));
    const queries: string[] = [];
    const restore = recordQueries(queries);
    try {
      const model = await read();
      expect(
        model.currentChildren.map(({ live, href }) => [live, href]),
      ).toEqual([
        [true, `/ticket/${member.slug}`],
        [false, `/ticket/${group.slug}`],
        [true, `/ticket/${pkg.slug}`],
      ]);
    } finally {
      restore();
    }
    expectOneListingRead(queries);
    expect(queries.length).toBeLessThanOrEqual(6);
  });

  it("resolves the group leaves the chain itself carries", async () => {
    const things = await addPage("Things", "things", 1);
    const { group } = await createGroupWithListings("Weekend", ["Tent"]);
    const onChain = await createTestListing({ name: "On chain" });
    await addPageItem(things.id, "group", group.id);
    await addPageItem(things.id, "listing", onChain.id);

    const model = await withRequestContext(() =>
      publicNavModel(targetKey("group", group.id)),
    );

    const weekend = nodesOf(model).find(
      (node) => node.href === `/ticket/${group.slug}`,
    );
    expect(weekend?.href).toBe(`/ticket/${group.slug}`);
    expect(weekend?.live).toBe(true);
    expect(weekend?.active).toBe(true);
    expect(model.submenuLevels[0]?.nodes.map((node) => node.label)).toEqual([
      "Weekend",
      "On chain",
    ]);
  });
});
