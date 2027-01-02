import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  catalogStemOf,
  deleteLabelKeyOf,
  recordDeletePage,
  resourceDeletePage,
} from "#templates/admin/delete-page.tsx";
import {
  type AdminResourcePagesConfig,
  defineAdminResourcePages,
  deleteLinkColumn,
  destinationNameColumn,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  setupAdminPageTest,
  withAdminRole,
  withOwnerRole,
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

const config = {
  basePath: "/admin/widgets",
  list: {
    add: "redirects.add_redirect",
    columns: [
      writableNameColumn(
        ({ id }) => `/admin/widgets/${id}/edit`,
        ({ name }) => name,
      ),
      {
        cell: ({ code }) => code,
        header: "Code",
      },
    ],
    empty: <p>No synthetic widgets.</p>,
    guide: "attendee-statuses",
    intro: <p data-list-intro="true">Manage synthetic widgets.</p>,
    reorder: {
      anchor: ({ id }) => String(id),
      path: ({ id }) => `/admin/widgets/${id}`,
    },
  },
  renderFields: () => (
    <input name="widgetName" type="text" value="new widget" />
  ),
  resource: "statuses",
  route: "settings",
} satisfies AdminResourcePagesConfig<SyntheticResource>;

const pages = defineAdminResourcePages<
  SyntheticResource,
  SyntheticResource,
  typeof config
>(config);

const listPage = (
  entities: SyntheticResource[],
  readOnly: boolean,
  error?: string,
  success?: string,
): string => {
  using _env = withEnv({
    READ_ONLY_FROM: readOnly ? "2020-01-01T00:00:00.000Z" : undefined,
  });
  return withOwnerRole(() => pages.listPage(entities, error, success));
};

describe("admin resource page factory", () => {
  beforeAll(setupAdminPageTest);

  it("the delete link column opens the row's delete page", () => {
    const column = deleteLinkColumn<SyntheticResource>(
      ({ id }) => `/delete/${id}`,
    );
    expect(
      String(typeof column.header === "function" ? column.header() : ""),
    ).toBe("Actions");
    expect(String(column.cell(entity, undefined, 0, [entity]))).toBe(
      '<a href="/delete/17">Delete</a>',
    );
  });

  it("the writable name column links to the row's edit page", () => {
    const column = writableNameColumn<SyntheticResource>(
      (item) => `/edit/${item.id}`,
      (item) => item.name,
    );
    expect(typeof column.header === "function" ? column.header() : "").toBe(
      "Name",
    );
    const cell = String(column.cell(entity, undefined, 0, [entity]));
    expectIncludesAll(cell, ["/edit/17", "Widget &amp; One"]);
  });

  it("the destination name column links allowed roles and shows bare text otherwise", () => {
    const column = destinationNameColumn<"imageEdit", SyntheticResource>(
      "imageEdit",
    );
    expect(typeof column.header === "function" ? column.header() : "").toBe(
      "Name",
    );
    expect(
      withOwnerRole(() => String(column.cell(entity, undefined, 0, [entity]))),
    ).toBe('<a href="/admin/images/17/edit">Widget &amp; One</a>');
    expect(
      withAdminRole("agent", () =>
        String(column.cell(entity, undefined, 0, [entity])),
      ),
    ).toBe("Widget &amp; One");
    const gated = destinationNameColumn<"status", SyntheticResource>(
      "status",
      "statusEdit",
    );
    expect(
      withOwnerRole(() => String(gated.cell(entity, undefined, 0, [entity]))),
    ).toBe('<a href="/admin/settings/statuses/17">Widget &amp; One</a>');
    expect(
      withAdminRole("agent", () =>
        String(gated.cell(entity, undefined, 0, [entity])),
      ),
    ).toBe("Widget &amp; One");
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    expect(
      withOwnerRole(() => String(column.cell(entity, undefined, 0, [entity]))),
    ).toBe("Widget &amp; One");
    expect(
      withOwnerRole(() => String(gated.cell(entity, undefined, 0, [entity]))),
    ).toBe("Widget &amp; One");
  });

  it("renders the synthetic list schema and writable row link", () => {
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
      "<title>Customer statuses",
      '<a class="btn" href="/admin/widgets/new">',
      "<span>Add redirect</span>",
      '<p class="guide-footer">',
      'href="/admin/guide#attendee-statuses"',
      "Customer statuses guide",
    ]);
  });

  it("renders the configured empty state instead of a table", () => {
    const html = listPage([], false);

    assertStringIncludes(html, "<p>No synthetic widgets.</p>");
    assert(!html.includes("<table"));
    assert(!html.includes("W-17"));
  });

  it("turns the name into text and hides actions in read-only mode", () => {
    const html = listPage([entity], true);

    assertStringIncludes(html, "<span>Widget &amp; One</span>");
    assert(!html.includes('href="/admin/widgets/17/edit"'));
    assert(!html.includes('href="/admin/widgets/new"'));
    assert(!html.includes('class="col-reorder"'));
    assert(!html.includes("/move-"));
    assertStringIncludes(html, "Customer statuses guide");
  });

  it("renders the create form from the synthetic field callback", () => {
    const html = withOwnerRole(() => pages.newPage("Widget name is required."));

    expectIncludesAll(html, [
      'action="/admin/widgets"',
      "Widget name is required.",
      "<title>Add customer status",
      "<h1>Add customer status</h1>",
      '<input name="widgetName" type="text" value="new widget">',
      "Create status",
      "/icons.svg#plus",
      // The sub-nav links no widget create page, so the list's nav key stays.
      '<a class="active" href="/admin/settings">',
    ]);
  });
});

describe("delete page table", () => {
  beforeAll(setupAdminPageTest);

  it("gives a record the stem and delete key of its delete page", () => {
    const record = {
      deleteDestination: "reviewDelete",
      list: "siteReviews",
    } as const;

    expect(catalogStemOf(record)).toBe("reviews");
    expect(deleteLabelKeyOf(record)).toBe("reviews.delete.submit");
  });

  it("refuses a record whose delete route has no delete page", () => {
    expect(() =>
      catalogStemOf({
        deleteDestination: "externalSources",
        list: "externalSources",
      }),
    ).toThrow("The delete route externalSources has no delete page");
  });

  it("renders every delete detail from the table and the record", () => {
    const html = withOwnerRole(() =>
      recordDeletePage("groupDelete", {
        args: ({ code }: SyntheticResource) => ({ slug: code }),
        children: ({ code }) => <p data-delete-extra="true">Code: {code}</p>,
        name: ({ name }) => name,
      })(entity, "Widget did not match."),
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

  it("names a page from its resource keys and escapes only the HTML", () => {
    const html = withOwnerRole(() =>
      recordDeletePage("userDelete", {
        args: (user: { id: number; level: string; name: string }) => ({
          level: user.level,
        }),
        name: (user) => user.name,
      })({ id: 4, level: "<owner>", name: "Al & Bo" }),
    );

    expectIncludesAll(html, [
      "<title>Delete User: Al &amp; Bo</title>",
      "<h1>Delete User</h1>",
      "<p>Warning: This will permanently delete the user Al &amp; Bo (&lt;owner&gt;)",
      "their username &quot;Al &amp; Bo&quot; into the box below:</p>",
      'action="/admin/users/4/delete"',
      '<button class="danger" type="submit">',
    ]);
  });

  it("leaves out the heading and opens with the warning", () => {
    const html = withOwnerRole(() =>
      resourceDeletePage("apiKeyDelete", {
        name: (apiKey: { id: number; name: string }) => apiKey.name,
        params: (apiKey) => ({ apiKeyId: apiKey.id }),
      })({ id: 9, name: "Zapier" }, "Name does not match."),
    );

    expectIncludesAll(html, [
      "<title>Delete: Zapier</title>",
      "Name does not match.",
      '<div class="prose"><p>Warning: This will permanently delete this API key.',
      'action="/admin/api-keys/9/delete"',
    ]);
    assert(!html.includes("<h1>"));
  });
});
