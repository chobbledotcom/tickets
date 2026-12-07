import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import { t } from "#i18n";
import { emptyListingDraft, type SeedDraft } from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import { createExampleData, postSeedDraft } from "#test-utils/seeds.ts";
import { testCookie } from "#test-utils/session.ts";

const TODAY = "2026-12-07";

const page = async (): Promise<string> => {
  const response = await awaitTestRequest("/admin/seeds", {
    cookie: await testCookie(),
  });
  expect(response.status).toBe(200);
  return response.text();
};

const draftWithTwoListings = (): SeedDraft => ({
  groups: [],
  listings: [
    ...exampleSeedDraft(TODAY).listings,
    { ...emptyListingDraft(), name: "Second listing" },
  ],
  reviews: [],
});

describeWithEnv("admin seeds handler", { db: true }, () => {
  it("serves the draft at its own address", async () => {
    const html = await page();
    expectIncludesAll(html, [
      t("admin.seeds.heading"),
      'name="listings.0.name"',
      'name="command"',
      'value="preview"',
      'href="/admin"',
    ]);
  });

  it("previews the draft and writes nothing", async () => {
    const response = await postSeedDraft(exampleSeedDraft(TODAY), "preview");
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      t("admin.seeds.preview.heading"),
      exampleSeedDraft(TODAY).listings[0]!.name,
      'name="previewed"',
    ]);
    expect(await getAllListings()).toHaveLength(0);
  });

  it("adds and removes group rows", async () => {
    const added = await postSeedDraft(exampleSeedDraft(TODAY), "addGroup");
    assertStringIncludes(await added.text(), 'name="groups.1.name"');

    const removed = await postSeedDraft(exampleSeedDraft(TODAY), "preview", {
      removeGroup: "0",
    });
    const html = await removed.text();
    assertStringIncludes(html, "No groups yet.");
    expect(html.includes('name="groups.0.name"')).toBe(false);
  });

  it("adds and removes review rows", async () => {
    const added = await postSeedDraft(exampleSeedDraft(TODAY), "addReview");
    assertStringIncludes(await added.text(), 'name="reviews.1.name"');

    const removed = await postSeedDraft(exampleSeedDraft(TODAY), "preview", {
      removeReview: "0",
    });
    const html = await removed.text();
    assertStringIncludes(html, "No reviews yet.");
    expect(html.includes('name="reviews.0.name"')).toBe(false);
  });

  it("creates the review and links it to its listing and its group", async () => {
    const draft = exampleSeedDraft(TODAY);
    await postSeedDraft(draft);
    const cookie = await testCookie();
    const list = await awaitTestRequest("/admin/site/reviews", { cookie });
    assertStringIncludes(
      await list.text(),
      `<a href="/admin/site/reviews/1/edit">${draft.reviews[0]!.name}</a></td><td>5</td><td>Monday 7 December 2026</td>`,
    );
    const edit = await awaitTestRequest("/admin/site/reviews/1/edit", {
      cookie,
    });
    expectIncludesAll(await edit.text(), [
      '<input checked name="reviewItems" type="checkbox" value="group:1">',
      '<input checked name="reviewItems" type="checkbox" value="listing:1">',
    ]);
  });

  it("creates the previewed draft and says exactly what was made", async () => {
    await createExampleData(TODAY);
    expect(await getAllListings()).toHaveLength(1);
  });

  it("refuses a draft that changed after the preview", async () => {
    const response = await postSeedDraft(exampleSeedDraft(TODAY), "create", {
      previewed: "another-draft",
    });
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), t("admin.seeds.preview_stale"));
    expect(await getAllListings()).toHaveLength(0);
  });

  it("adds and removes rows without writing anything", async () => {
    const added = await postSeedDraft(exampleSeedDraft(TODAY), "addListing");
    expect(added.status).toBe(200);
    assertStringIncludes(await added.text(), 'name="listings.1.name"');

    const removed = await postSeedDraft(
      draftWithTwoListings(),
      "removeListing",
      { removeListing: "0" },
    );
    expect(removed.status).toBe(200);
    const html = await removed.text();
    assertStringIncludes(html, 'name="listings.0.name"');
    expect(html.includes('name="listings.1.name"')).toBe(false);
    expect(await getAllListings()).toHaveLength(0);
  });

  it("shows a row error and writes nothing", async () => {
    const draft = exampleSeedDraft(TODAY);
    const response = await postSeedDraft(
      { ...draft, listings: [{ ...draft.listings[0]!, name: "" }] },
      "preview",
    );
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      t("admin.seeds.error.listing_name"),
    );
    expect(await getAllListings()).toHaveLength(0);
  });

  it("checks the draft again on create and writes nothing for a bad row", async () => {
    const draft = exampleSeedDraft(TODAY);
    const response = await postSeedDraft({
      groups: [],
      listings: [{ ...draft.listings[0]!, name: "" }],
      reviews: [],
    });
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      t("admin.seeds.error.listing_name"),
    );
    expect(await getAllListings()).toHaveLength(0);
  });

  it("stops at a refused row and says what it made before it", async () => {
    const taken = exampleSeedDraft(TODAY).listings[0]!;
    await postSeedDraft({ groups: [], listings: [taken], reviews: [] });
    const response = await postSeedDraft({
      groups: [],
      listings: [
        { ...taken, name: "First new listing" },
        taken,
        { ...taken, name: "Second new listing" },
      ],
      reviews: [],
    });
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      t("admin.seeds.created_partial", {
        attendees: 0,
        groups: 0,
        listings: 1,
        reason: "Name is already in use by another listing or group",
        reviews: 0,
      }),
    );
    const names = (await getAllListings()).map((listing) => listing.name);
    expect(names.toSorted()).toEqual(
      ["First new listing", taken.name].toSorted(),
    );
  });
});
