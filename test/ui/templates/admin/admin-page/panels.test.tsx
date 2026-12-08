/**
 * The edit panels a record page's Edit tab is built from: the rejection
 * message above the form, and the route the form posts back to.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { editPanel, recordEditPanel } from "#templates/admin/admin-page.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const FIELDS = <input name="name" type="text" />;

describe("the edit panel", () => {
  beforeAll(setupAdminPageTest);

  it("shows the reason a save was refused, above the fields", () => {
    const html = String(editPanel("Name is taken")(FIELDS));

    assertStringIncludes(html, "Name is taken");
    expect(html.indexOf("Name is taken")).toBeLessThan(html.indexOf("<input"));
  });

  it("shows the fields alone when nothing was refused", () => {
    const html = String(editPanel()(FIELDS));

    expect(html).toBe('<input name="name" type="text">');
  });
});

describe("a record's edit panel", () => {
  beforeAll(setupAdminPageTest);

  const panel = recordEditPanel("holidayEdit", "Save the holiday", {
    legend: "Holiday dates",
  });

  it("posts to the route that edits the record it names", () => {
    const html = String(panel(9, undefined, FIELDS));

    expectIncludesAll(html, [
      'action="/admin/holidays/9/edit"',
      "<legend>Holiday dates</legend>",
      "Save the holiday",
      '<input name="name" type="text">',
    ]);
  });

  it("keeps the rejection message above the form", () => {
    const html = String(panel(9, "Name is taken", FIELDS));

    assertStringIncludes(html, "Name is taken");
    expect(html.indexOf("Name is taken")).toBeLessThan(html.indexOf("<form"));
  });
});
