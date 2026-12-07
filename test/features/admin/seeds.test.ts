import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import { t } from "#i18n";
import { emptyListingDraft, type SeedDraft } from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import {
  expectFlashRedirect,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import { postSeedDraft } from "#test-utils/seeds.ts";
import { testCookie } from "#test-utils/session.ts";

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
    ...exampleSeedDraft().listings,
    { ...emptyListingDraft(), name: "Second listing" },
  ],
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
    const response = await postSeedDraft(exampleSeedDraft(), "preview");
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      t("admin.seeds.preview.heading"),
      exampleSeedDraft().listings[0]!.name,
      'name="previewed"',
    ]);
    expect(await getAllListings()).toHaveLength(0);
  });

  it("adds and removes group rows", async () => {
    const added = await postSeedDraft(exampleSeedDraft(), "addGroup");
    assertStringIncludes(await added.text(), 'name="groups.1.name"');

    const removed = await postSeedDraft(exampleSeedDraft(), "preview", {
      removeGroup: "0",
    });
    const html = await removed.text();
    assertStringIncludes(html, "No groups yet.");
    expect(html.includes('name="groups.0.name"')).toBe(false);
  });

  it("creates the previewed draft and says exactly what was made", async () => {
    const response = await postSeedDraft(exampleSeedDraft());
    await expectFlashRedirect(
      "/admin/seeds",
      t("admin.seeds.created", { attendees: 5, groups: 1, listings: 1 }),
      true,
    )(response);
    expect(await getAllListings()).toHaveLength(1);
  });

  it("refuses a draft that changed after the preview", async () => {
    const response = await postSeedDraft(exampleSeedDraft(), "create", {
      previewed: "another-draft",
    });
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), t("admin.seeds.preview_stale"));
    expect(await getAllListings()).toHaveLength(0);
  });

  it("adds and removes rows without writing anything", async () => {
    const added = await postSeedDraft(exampleSeedDraft(), "addListing");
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
    const draft = exampleSeedDraft();
    const response = await postSeedDraft(
      { groups: draft.groups, listings: [{ ...draft.listings[0]!, name: "" }] },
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
    const draft = exampleSeedDraft();
    const response = await postSeedDraft({
      groups: [],
      listings: [{ ...draft.listings[0]!, name: "" }],
    });
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      t("admin.seeds.error.listing_name"),
    );
    expect(await getAllListings()).toHaveLength(0);
  });

  it("stops at a refused row and says what it made before it", async () => {
    const taken = exampleSeedDraft().listings[0]!;
    await postSeedDraft({ groups: [], listings: [taken] });
    const response = await postSeedDraft({
      groups: [],
      listings: [
        { ...taken, name: "First new listing" },
        taken,
        { ...taken, name: "Second new listing" },
      ],
    });
    expect(response.status).toBe(200);
    assertStringIncludes(
      await response.text(),
      t("admin.seeds.created_partial", {
        attendees: 0,
        groups: 0,
        listings: 1,
        reason: "Name is already in use by another listing or group",
      }),
    );
    const names = (await getAllListings()).map((listing) => listing.name);
    expect(names.toSorted()).toEqual(
      ["First new listing", taken.name].toSorted(),
    );
  });
});
