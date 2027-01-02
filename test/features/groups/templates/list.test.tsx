import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminGroupNewPage,
  groupPages,
} from "#features/groups/page-templates.tsx";
import { ensureAdminSurface } from "#shared/admin-surface/context.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testGroup } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const GROUP = testGroup({
  id: 7,
  name: "Family <script>",
  slug: 'family-"weekend"',
});

describe("admin groups pages", () => {
  beforeAll(setupAdminPageTest);

  it("renders populated rows with safe staff detail links and the guide", () => {
    const second = testGroup({ id: 8, name: "Summer", slug: "summer" });
    const html = withOwnerRole(() => groupPages.listPage([GROUP, second]));

    expectIncludesAll(html, [
      "<th>Name</th><th>Slug</th>",
      '<a href="/admin/groups/7">Family &lt;script&gt;</a>',
      "family-&quot;weekend&quot;",
    ]);
    assert(!html.includes("Family <script>"));
    expect(html.indexOf("Family &lt;script&gt;")).toBeLessThan(
      html.indexOf(">Summer<"),
    );
    assertStringIncludes(html, 'href="/admin/guide#packages"');
  });

  it("links an editor to the group and hides the forbidden staff guide", () => {
    // The group page opens on the first tab its viewer can see, so an editor
    // following this link lands on Edit.
    const html = ensureAdminSurface("editor", () =>
      groupPages.listPage([GROUP]),
    );

    assertStringIncludes(
      html,
      '<a href="/admin/groups/7">Family &lt;script&gt;</a>',
    );
    assert(!html.includes('href="/admin/guide#packages"'));
    assert(!html.includes("Packages guide"));
  });

  it("marks the groups list as the section the page belongs to", () => {
    const html = withOwnerRole(() => groupPages.listPage([GROUP]));

    assertStringIncludes(html, '<a class="active" href="/admin/groups">');
  });

  it("renders the empty state without an empty table", async () => {
    const html = await withRequestContext(
      () => withOwnerRole(() => groupPages.listPage([])),
      { flash: { success: "Group deleted." } },
    );

    expectIncludesAll(html, ["Group deleted.", "No groups configured."]);
    assert(!html.includes("<table"));
    assertStringIncludes(html, 'href="/admin/guide#packages"');
  });

  it("renders the create form with empty group fields and no editable slug", async () => {
    const html = await withRequestContext(
      () => withOwnerRole(() => adminGroupNewPage()),
      { flash: { error: "Fix the group." } },
    );

    expectIncludesAll(html, [
      "Fix the group.",
      'action="/admin/groups"',
      'name="name"',
      'name="description"',
      'name="maxAttendees"',
      'name="termsAndConditions"',
    ]);
    for (const name of ["hidden", "isPackage", "hidePackageListings"]) {
      expect(html).toMatch(
        new RegExp(
          `<input(?=[^>]*name="${name}")(?=[^>]*type="checkbox")(?=[^>]*value="1")[^>]*>`,
        ),
      );
    }
    // A fresh group's page offers its hidden listings until the operator
    // unticks the box, so that box alone starts checked.
    expect(html).toMatch(
      /<input(?=[^>]*name="showHiddenListings")(?=[^>]*value="1")[^>]*checked[^>]*>/,
    );
    expect(html).toMatch(
      /<input(?=[^>]*name="hidden")(?=[^>]*value="1")(?![^>]*checked)[^>]*>/,
    );
    // The page's own address marks the Add entry as where you are.
    assertStringIncludes(html, '<a class="active" href="/admin/groups/new">');
    assert(!html.includes('name="slug"'));
    assertStringIncludes(html, "Create Group");
  });
});
