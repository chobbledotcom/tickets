import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { checkSeedDraft } from "#shared/seeds/blueprint.ts";
import { draftRevision, emptyListingDraft } from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { MAX_SEED_LISTINGS } from "#shared/seeds/limits.ts";
import { previewOf } from "#shared/seeds/preview.ts";
import { adminSeedsPage } from "#templates/admin/seeds.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const draft = exampleSeedDraft();

describe("adminSeedsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the draft rows, the preview action, and the way back", () => {
    const html = adminSeedsPage(OWNER_SESSION, { draft, problems: [] });
    expectIncludesAll(html, [
      "Example data",
      'name="listings.0.name"',
      'value="addListing"',
      'value="preview"',
      'href="/admin"',
    ]);
  });

  it("offers create only with a preview", () => {
    const plain = adminSeedsPage(OWNER_SESSION, { draft, problems: [] });
    expect(plain.includes('value="create"')).toBe(false);

    const checked = checkSeedDraft(draft);
    if (!checked.ok) throw new Error("The example draft is not valid");
    const html = adminSeedsPage(OWNER_SESSION, {
      draft,
      preview: previewOf(checked.blueprint),
      problems: [],
      revision: draftRevision(draft),
    });
    expectIncludesAll(html, [
      "Preview",
      'value="create"',
      'name="previewed"',
      "#plus",
    ]);
  });

  it("shows a row error beside its field", () => {
    const html = adminSeedsPage(OWNER_SESSION, {
      draft,
      problems: [
        { field: "listings.0.name", key: "admin.seeds.error.listing_name" },
      ],
    });
    assertStringIncludes(html, "Enter a name for this listing.");
    assertStringIncludes(html, "field-error");
  });

  it("says when a section is full and turns its add button off", () => {
    const full = {
      listings: Array.from({ length: MAX_SEED_LISTINGS }, emptyListingDraft),
    };
    const html = adminSeedsPage(OWNER_SESSION, { draft: full, problems: [] });
    expectIncludesAll(html, [
      "You can add up to 30 rows here.",
      '<button class="secondary" disabled',
    ]);
    const open = adminSeedsPage(OWNER_SESSION, { draft, problems: [] });
    expect(open.includes("You can add up to")).toBe(false);
  });

  it("says when the draft and its preview hold no listing", () => {
    const empty = { listings: [] };
    const html = adminSeedsPage(OWNER_SESSION, {
      draft: empty,
      preview: previewOf({ listings: [] }),
      problems: [],
      revision: draftRevision(empty),
    });
    expectIncludesAll(html, ["No listings yet.", "No listings."]);
  });

  it("offers the listing type, the date, and the day choice of a row", () => {
    const html = adminSeedsPage(OWNER_SESSION, {
      draft: {
        listings: [
          {
            ...draft.listings[0]!,
            customisableDays: true,
            date: "2026-12-20",
            listingType: "daily",
          },
        ],
      },
      problems: [],
    });
    expectIncludesAll(html, [
      '<option value="daily" selected>Daily</option>',
      'name="listings.0.date"',
      'value="2026-12-20"',
      '<input type="checkbox" name="listings.0.customisableDays" value="1" checked>',
    ]);
    const plain = adminSeedsPage(OWNER_SESSION, { draft, problems: [] });
    expectIncludesAll(plain, [
      '<option value="standard" selected>Standard</option>',
      '<input type="checkbox" name="listings.0.customisableDays" value="1">',
    ]);
  });

  it("marks each row, so the browser posts a blank row back", () => {
    const html = adminSeedsPage(OWNER_SESSION, { draft, problems: [] });
    assertStringIncludes(
      html,
      '<input name="listings.0.present" type="hidden" value="1">',
    );
  });
});
