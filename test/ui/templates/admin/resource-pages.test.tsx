import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import {
  recordDeletePage,
  recordDeleteRoute,
  resourceDeletePage,
} from "#templates/admin/delete-page.tsx";
import {
  type AdminResourcePagesConfig,
  defineAdminResourcePages,
  pageLabels,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";

type SyntheticResource = {
  code: string;
  id: number;
  name: string;
};

const entity: SyntheticResource = {
  code: "W-17",
  id: 17,
  name: "Widget & One",
};
const secondEntity: SyntheticResource = {
  code: "W-18",
  id: 18,
  name: "Widget Two",
};

const config: AdminResourcePagesConfig<SyntheticResource> = {
  active: "/admin/settings",
  basePath: "/admin/widgets",
  delete: {
    args: ({ code }) => ({ slug: code }),
    children: ({ code }) => <p data-delete-extra="true">Code: {code}</p>,
    name: ({ name }) => name,
    route: "groupDelete",
  },
  labels: {
    addHeading: "Add synthetic widget",
    addSubmit: "Create synthetic widget",
    addTitle: "New synthetic widget",
    listTitle: "Synthetic widgets",
  },
  list: {
    actions: <a href="/admin/widgets/new">Add synthetic widget</a>,
    columns: [
      writableNameColumn(
        ({ id }) => `/admin/widgets/${id}/edit`,
        ({ name }) => name,
      ),
      {
        cell: ({ code }) => code,
        header: "Code",
        key: "code",
      },
    ],
    empty: <p>No synthetic widgets.</p>,
    guideFooter: <p data-guide-footer="true">Synthetic widget guide</p>,
    intro: <p data-list-intro="true">Manage synthetic widgets.</p>,
    reorder: {
      anchor: ({ id }) => String(id),
      path: ({ id }) => `/admin/widgets/${id}`,
    },
  },
  renderFields: (current) => (
    <input
      name="widgetName"
      type="text"
      value={current === undefined ? "new widget" : current.name}
    />
  ),
};

const pages = defineAdminResourcePages(config);

const listPage = (
  entities: SyntheticResource[],
  readOnly: boolean,
  error?: string,
  success?: string,
): string => {
  using _env = withEnv({
    READ_ONLY_FROM: readOnly ? "2020-01-01T00:00:00.000Z" : undefined,
  });
  return pages.listPage(entities, OWNER_SESSION, error, success);
};

describe("admin resource page factory", () => {
  beforeAll(setupAdminPageTest);

  test("builds one resource's list and create labels from its key", () => {
    // Every role reads its own scheme key, so a swap between the list and
    // create pages, or a Title Case copy slip, fails here.
    expect(pageLabels("statuses")).toEqual({
      addHeading: "Add attendee status",
      addSubmit: "Create status",
      addTitle: "Add attendee status",
      listTitle: "Attendee statuses",
    });
  });

  test("the writable name column keys itself as the row's name", () => {
    const column = writableNameColumn<SyntheticResource>(
      (item) => `/edit/${item.id}`,
      (item) => item.name,
    );
    // The key names the column in the table's identity checks (uniqueness,
    // hidden keys, filters), so an empty key would break those silently.
    expect(column.key).toBe("name");
    const cell = String(column.cell(entity, undefined, 0, [entity]));
    expectIncludesAll(cell, ["/edit/17", "Widget &amp; One"]);
  });

  test("renders the synthetic list schema and writable row link", () => {
    const html = listPage(
      [entity, secondEntity],
      false,
      "Could not load widgets.",
      "Widgets loaded.",
    );

    expectIncludesAll(html, [
      "Could not load widgets.",
      "Widgets loaded.",
      '<p data-list-intro="true">Manage synthetic widgets.</p>',
      '<th class="col-reorder"></th><th>Name</th><th>Code</th>',
      '<a href="/admin/widgets/17/edit">Widget &amp; One</a>',
      "<td>W-17</td>",
      'action="/admin/widgets/17/move-after"',
      'action="/admin/widgets/18/move-before"',
      '<a href="/admin/widgets/new">Add synthetic widget</a>',
      '<p data-guide-footer="true">Synthetic widget guide</p>',
    ]);
  });

  test("renders the configured empty state instead of a table", () => {
    const html = listPage([], false);

    assertStringIncludes(html, "<p>No synthetic widgets.</p>");
    assert(!html.includes("<table"));
    assert(!html.includes("W-17"));
  });

  test("turns the name into text and hides actions in read-only mode", () => {
    const html = listPage([entity], true);

    assertStringIncludes(html, "<span>Widget &amp; One</span>");
    assert(!html.includes('href="/admin/widgets/17/edit"'));
    assert(!html.includes('href="/admin/widgets/new"'));
    assert(!html.includes('class="col-reorder"'));
    assert(!html.includes("/move-"));
    assertStringIncludes(html, "Synthetic widget guide");
  });

  test("renders the create form from the synthetic field callback", () => {
    const html = pages.newPage(OWNER_SESSION, "Widget name is required.");

    expectIncludesAll(html, [
      'action="/admin/widgets"',
      "Widget name is required.",
      "<h1>Add synthetic widget</h1>",
      '<input name="widgetName" type="text" value="new widget">',
      "Create synthetic widget",
      "/icons.svg#plus",
    ]);
  });

  test("renders every delete detail from the table and the record", () => {
    const html = pages.deletePage(
      entity,
      OWNER_SESSION,
      "Widget did not match.",
    );

    expectIncludesAll(html, [
      'action="/admin/groups/17/delete"',
      "Widget did not match.",
      "<h1>Delete Group</h1>",
      "the group <strong>Widget &amp; One</strong> (W-17)?",
      "<p>Listings in this group will not be deleted.",
      "Type the group name &quot;Widget &amp; One&quot; to confirm.",
      '<p data-delete-extra="true">Code: W-17</p>',
      'name="confirmIdentifier" placeholder="Widget &amp; One" required',
      '<button type="submit">',
      "Delete Group",
    ]);
  });
});

describe("delete page table", () => {
  beforeAll(setupAdminPageTest);

  test("names a page from its resource keys and escapes only the HTML", () => {
    const html = recordDeletePage("userDelete", {
      args: (user: { id: number; level: string; name: string }) => ({
        level: user.level,
      }),
      name: (user) => user.name,
    })({ id: 4, level: "<owner>", name: "Al & Bo" }, OWNER_SESSION);

    expectIncludesAll(html, [
      "<title>Delete User: Al &amp; Bo</title>",
      "<h1>Delete User</h1>",
      "<p>Warning: This will permanently delete the user Al &amp; Bo (&lt;owner&gt;)",
      "their username &quot;Al &amp; Bo&quot; into the box below:</p>",
      'action="/admin/users/4/delete"',
      '<button class="danger" type="submit">',
    ]);
  });

  test("leaves out the heading and opens with the warning", () => {
    const html = resourceDeletePage("apiKeyDelete", {
      name: (apiKey: { id: number; name: string }) => apiKey.name,
      params: (apiKey) => ({ apiKeyId: apiKey.id }),
    })({ id: 9, name: "Zapier" }, OWNER_SESSION, "Name does not match.");

    expectIncludesAll(html, [
      "<title>Delete: Zapier</title>",
      "Name does not match.",
      '<div class="prose"><p>Warning: This will permanently delete this API key.',
      'action="/admin/api-keys/9/delete"',
    ]);
    assert(!html.includes("<h1>"));
  });

  test("refuses a list whose records have no delete page", () => {
    expect(() => recordDeleteRoute("users")).not.toThrow();
    expect(() => recordDeleteRoute("invoices")).toThrow(
      'No delete page is declared for "invoiceDelete"',
    );
  });
});
