import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { contentEntityEditPanel } from "#templates/admin/site-content.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("contentEntityEditPanel", () => {
  setupAdminPageTest();

  /** A form with one name box that echoes the values it draws. */
  const nameForm = (draw: (values: Record<string, unknown>) => string) => ({
    fields: [{ label: "Name", name: "name", type: "text" }] as const,
    render: draw,
  });

  it("renders one entity's edit form posting to its update route", () => {
    const panel = contentEntityEditPanel<{ id: number; name: string }>(
      "/admin/site/news",
      () => nameForm((values) => `<input name="name" value="${values.name}">`),
    );

    const html = String(panel({ id: 17, name: "Launch &amp; Learn" }));
    expectIncludesAll(html, [
      'action="/admin/site/news/17/edit"',
      'value="Launch &amp; Learn"',
      "Save Changes",
    ]);
  });

  it("pre-fills only the boxes the form draws", () => {
    const panel = contentEntityEditPanel<{ id: number; name: string }>(
      "/admin/site/news",
      () => nameForm((values) => `<pre>${JSON.stringify(values)}</pre>`),
    );

    expect(String(panel({ id: 17, name: "Stored" }))).toContain(
      '<pre>{"name":"Stored"}</pre>',
    );
  });

  it("a rejected edit shows the message over the submitted values", () => {
    const panel = contentEntityEditPanel<{ id: number; name: string }>(
      "/admin/site/news",
      () => nameForm((values) => `<i>${values.name}</i>`),
    );

    const html = String(
      panel(
        { id: 17, name: "Stored" },
        { error: "Slug is reserved", values: { name: "Submitted" } },
      ),
    );
    expectIncludesAll(html, [
      "Slug is reserved",
      "<legend>Stored</legend>",
      "<i>Submitted</i>",
    ]);
    expect(html.indexOf("Slug is reserved")).toBeLessThan(
      html.indexOf("<i>Submitted</i>"),
    );
    expect(html).not.toContain("<i>Stored</i>");
  });
});
