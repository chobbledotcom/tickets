import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminGroupDeletePage } from "#features/groups/delete-page.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testGroup } from "#test-utils/factories.ts";

const group = testGroup({ id: 5, name: "Autumn Tours", slug: "autumn-tours" });

describe("adminGroupDeletePage", () => {
  beforeAll(setupAdminPageTest);

  it("renders the heading, confirm copy, note, and prompt", () => {
    const html = withOwnerRole(() => adminGroupDeletePage(group));

    expectIncludesAll(html, [
      'action="/admin/groups/5/delete"',
      "<h1>Delete Group</h1>",
      "Are you sure you want to delete the group <strong>Autumn Tours</strong> (autumn-tours)?",
      "<p>Listings in this group will not be deleted. They will be moved out of the group.</p>",
      "Type the group name &quot;Autumn Tours&quot; to confirm.",
      'name="confirmIdentifier" placeholder="Autumn Tours" required',
    ]);
  });

  it("escapes the group name inside the confirm copy", () => {
    const tricky = testGroup({
      id: 6,
      name: "Fish & Chips <b>",
      slug: "fish-chips",
    });

    const html = withOwnerRole(() => adminGroupDeletePage(tricky));

    assertStringIncludes(html, "<strong>Fish &amp; Chips &lt;b&gt;</strong>");
    assert(!html.includes("Chips <b>"));
  });

  it("renders a non-dangerous submit button", () => {
    const html = withOwnerRole(() => adminGroupDeletePage(group));

    assert(!html.includes('<button class="danger" type="submit">'));
    expectIncludesAll(html, ["/icons.svg#check", "Delete Group"]);
  });

  it("renders a rejected-submit error", () => {
    const html = withOwnerRole(() =>
      adminGroupDeletePage(group, "Group Name does not match."),
    );

    assertStringIncludes(html, "Group Name does not match.");
  });
});
