import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminDeactivateGroupPage,
  adminDuplicateGroupPage,
  adminReactivateGroupPage,
} from "#features/groups/action-templates.tsx";
import { resetI18nForTest } from "#i18n";
import { FormParams } from "#shared/forms/data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { testGroup, testListingWithCount } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { useSetting } from "#test-utils/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";

const GROUP = testGroup({ id: 17, name: "Summer <Crew>" });
const ACTIVE = testListingWithCount({ active: true, id: 4 });
const INACTIVE = testListingWithCount({ active: false, id: 5 });

const embeddedListingsJson = (html: string): string => {
  const match = html.match(
    /<script id="duplicate-preview-listings" type="application\/json">([\s\S]*?)<\/script>/,
  );
  const json = match?.[1];
  if (json === undefined) {
    throw new Error("Duplicate preview JSON script was not rendered");
  }
  return json;
};

describe("admin group action templates", () => {
  beforeAll(setupAdminPageTest);
  useSetting({ timezone: "UTC" });

  it("renders the duplicate form and its initial preview", () => {
    const listing = testListingWithCount({
      date: "2026-08-03T14:30:00.000Z",
      id: 9,
      name: "Afternoon session",
    });
    // A name holding the word "mutated": under a non-empty initial find, its
    // new-name preview would differ. The initial find is empty, so the
    // preview shows the name exactly.
    const watchMutated = testListingWithCount({
      id: 10,
      name: "Unmutated session",
    });
    const html = withOwnerRole(() =>
      adminDuplicateGroupPage(GROUP, [listing, watchMutated], "Try again."),
    );

    expectIncludesAll(html, [
      "Try again.",
      'action="/admin/groups/17/duplicate"',
      'data-duplicate-preview data-timezone="UTC"',
    ]);
    expect(html).toMatch(
      /<input(?=[^>]*name="newName")(?=[^>]*required)(?=[^>]*type="text")(?=[^>]*value="Summer &lt;Crew&gt; \(copy\)")[^>]*>/,
    );
    // The find field starts empty (its own nameFind input shows no value),
    // and its copy heads a prose block.
    expectIncludesAll(html, [
      "<td data-preview-original-name>",
      '<div class="prose"><h1>Duplicate Group</h1>',
      // The nested nav highlight matches the landing's Groups section.
      '<a class="active" href="/admin/groups"',
    ]);
    // The find/replace pairs keep their input kinds.
    expect(html).toMatch(
      /<input(?=[^>]*name="nameReplace")(?=[^>]*type="text")[^>]*>/,
    );
    expect(html).toMatch(
      /<input(?=[^>]*max="9999-12-31")(?=[^>]*name="dateReplace")(?=[^>]*type="date")[^>]*>/,
    );
    for (const name of ["nameFind", "nameReplace", "dateFind", "dateReplace"]) {
      assertStringIncludes(html, `name="${name}"`);
    }
    expectIncludesAll(html, [
      '<tbody data-duplicate-preview-rows="">',
      // The preview table tags each cell with the JS preview hooks (a boolean
      // attribute renders with no value), and the find/replace inputs carry
      // their kinds.
      "<td data-preview-original-name>",
      "<td data-preview-new-name>",
      "<td data-preview-original-date>",
      "<td data-preview-new-date>",
    ]);
    expect(html).toMatch(/<input(?=[^>]*name="nameFind")(?=[^>]*type="text")/);
    expect(html).toMatch(
      /<input(?=[^>]*max="9999-12-31")(?=[^>]*name="dateFind")(?=[^>]*type="date")/,
    );
    expectIncludesAll(html, [
      'id="duplicate-group-form"',
      "<span>Duplicate Group</span>",
      // A name whose text would change under any non-empty find still previews
      // unchanged: the initial find is empty.
      "<td data-preview-original-name>Afternoon session</td>",
      "<td data-preview-new-name>Unmutated session</td>",
      '<tr data-listing-id="9">',
      "Afternoon session",
      "2026-08-03 14:30",
    ]);
  });

  it("renders the restored replacements into the fields and the preview", async () => {
    // A failed duplicate stashes the submitted values; the follow-up GET
    // renders them back into the fields AND opens the preview on them.
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams(
          "dateFind=2026-03-02&dateReplace=2026-03-09&nameFind=First&nameReplace=Second&newName=Chosen Copy",
        ),
      );
      const listing = testListingWithCount({
        date: "2026-03-02T18:00:00.000Z",
        id: 4,
        name: "First Night",
      });

      const html = withOwnerRole(() =>
        adminDuplicateGroupPage(GROUP, [listing]),
      );

      expectIncludesAll(html, [
        'value="Chosen Copy"',
        'value="First"',
        'value="Second"',
        'value="2026-03-02"',
        'value="2026-03-09"',
        // The preview opens on the restored replacements, not on empty ones:
        // the new-name and new-date cells already show the computed result.
        "<td data-preview-new-name>Second Night</td>",
        "<td data-preview-new-date>2026-03-09 18:00</td>",
        "<td data-preview-original-name>First Night</td>",
        "<td data-preview-original-date>2026-03-02 18:00</td>",
      ]);
    });
  });

  it("restores a submitted empty new name as empty", async () => {
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("newName="));

      const html = withOwnerRole(() =>
        adminDuplicateGroupPage(GROUP, [ACTIVE]),
      );

      // The operator submitted an empty name, so the field comes back empty:
      // the "<group> (copy)" default must not resurface over that choice.
      assert(!html.includes("(copy)"));
    });
  });

  it("restores each replacement independently when one is absent", async () => {
    // A submitted form may carry one field of a pair and not its partner
    // (the POST stores what it received). The absent side falls back to
    // empty, so an empty dateFind leaves the dates unshifted and an empty
    // nameReplace deletes the find text instead of substituting it.
    await withRequestContext(async () => {
      setSavedFormData(new FormParams("dateReplace=2026-03-09&nameFind=First"));

      const listing = testListingWithCount({
        date: "2026-03-02T18:00:00.000Z",
        id: 4,
        name: "First Night",
      });

      const html = withOwnerRole(() =>
        adminDuplicateGroupPage(GROUP, [listing]),
      );

      expectIncludesAll(html, [
        'value="2026-03-09"',
        'value="First"',
        "<td data-preview-new-name> Night</td>",
        "<td data-preview-new-date>2026-03-02 18:00</td>",
      ]);
    });
  });

  it("restores the date shift when only the reference date was submitted", async () => {
    // The mirrored asymmetry: dateFind present, dateReplace absent. The
    // absent replace falls back to empty, so the empty replace leaves the
    // dates unshifted.
    await withRequestContext(async () => {
      setSavedFormData(
        new FormParams("dateFind=2026-03-02&nameFind=First&nameReplace=Second"),
      );

      const listing = testListingWithCount({
        date: "2026-03-02T18:00:00.000Z",
        id: 4,
        name: "First Night",
      });

      const html = withOwnerRole(() =>
        adminDuplicateGroupPage(GROUP, [listing]),
      );

      expectIncludesAll(html, [
        'value="2026-03-02"',
        'value="Second"',
        "<td data-preview-new-name>Second Night</td>",
        "<td data-preview-new-date>2026-03-02 18:00</td>",
      ]);
    });
  });

  it("neutralises closing tags in embedded listing JSON without changing its data", () => {
    const dangerousName = '</script><script>alert("owned")</script>&';
    const listing = testListingWithCount({
      date: "2026-08-03T14:30:00.000Z",
      id: 9,
      name: dangerousName,
    });
    const html = withOwnerRole(() => adminDuplicateGroupPage(GROUP, [listing]));
    const json = embeddedListingsJson(html);

    expect(json).toBe(
      '[{"date":"2026-08-03T14:30:00.000Z","id":9,"name":"\\u003c/script>\\u003cscript>alert(\\"owned\\")\\u003c/script>&"}]',
    );
    expect(JSON.parse(json)).toEqual([
      { date: listing.date, id: listing.id, name: dangerousName },
    ]);
    assert(!html.includes('</script><script>alert("owned")'));
    assertStringIncludes(
      html,
      "&lt;/script&gt;&lt;script&gt;alert(&quot;owned&quot;)&lt;/script&gt;&amp;",
    );
  });

  it("renders the duplicate empty state with an empty JSON payload", () => {
    const html = withOwnerRole(() => adminDuplicateGroupPage(GROUP, []));

    assertStringIncludes(html, "This group has no listings");
    assert(!html.includes("data-duplicate-preview-rows"));
    expect(embeddedListingsJson(html)).toBe("[]");
  });

  it("uses the current site words throughout both confirmations", () => {
    using _env = withEnv({
      I18N_REPLACEMENTS: "listing|event,group|team,warning|caution",
    });
    const submitText = (html: string) =>
      pageRoot(html)
        .querySelector('form[action^="/admin/groups/"] button[type="submit"]')
        ?.textContent.trim();
    resetI18nForTest();
    try {
      const off = withOwnerRole(() =>
        adminDeactivateGroupPage(GROUP, [ACTIVE]),
      );
      expectIncludesAll(off, [
        "<strong>Caution:</strong>",
        "1 active event",
        "</strong>. For each deactivated event:",
        "The public event page will return a 404 error",
      ]);
      expect(submitText(off)).toBe("Deactivate Team");
      const on = withOwnerRole(() =>
        adminReactivateGroupPage(GROUP, [INACTIVE]),
      );
      expectIncludesAll(on, ["1 event in", "Their public event pages"]);
      expect(submitText(on)).toBe("Reactivate Team");
    } finally {
      resetI18nForTest();
    }
  });

  it("renders the deactivate confirmation for active listings as dangerous", () => {
    const html = withOwnerRole(() =>
      adminDeactivateGroupPage(
        GROUP,
        [ACTIVE, INACTIVE],
        "Name did not match.",
      ),
    );

    expectIncludesAll(html, [
      "Name did not match.",
      'action="/admin/groups/17/deactivate"',
      "1 active listing",
      "Warning:",
      '<button class="danger" type="submit">',
    ]);
    expect(html).toMatch(
      /<input(?=[^>]*name="confirmIdentifier")(?=[^>]*placeholder="Summer &lt;Crew&gt;")(?=[^>]*required)[^>]*>/,
    );
    // The warning lead is bold wording, joined to the count that follows it.
    expectIncludesAll(html, [
      "<strong>Warning:</strong> Deactivating this group will deactivate 1",
      // The confirm page sits in the Groups nav section like the landing does.
      '<a class="active" href="/admin/groups"',
    ]);
  });

  it("renders the reactivate confirmation for inactive listings as safe", () => {
    // Two active and one inactive: the reactivate page counts the INACTIVE
    // listing, so the fixture must differ in each direction.
    const html = withOwnerRole(() =>
      adminReactivateGroupPage(GROUP, [ACTIVE, ACTIVE, INACTIVE]),
    );

    expectIncludesAll(html, [
      'action="/admin/groups/17/reactivate"',
      "1 listing in <strong>Summer &lt;Crew&gt;</strong>.",
      "public listing pages will be accessible",
    ]);
    assert(!html.includes("Warning:"));
    assert(!html.includes('<button class="danger" type="submit">'));
    expectIncludesAll(html, [
      'name="confirmIdentifier"',
      // An activate-flipping page still sits in the Groups nav section, so the
      // nav highlights Groups the way the landing does.
      '<a class="active" href="/admin/groups"',
    ]);
  });
});
