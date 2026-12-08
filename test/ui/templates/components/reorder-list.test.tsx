import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { TableColumn } from "#shared/tables/column.ts";
import {
  itemsOrEmptyNote,
  orderedChildSection,
  parentCountColumns,
  reorderableListPage,
} from "#templates/components/reorder-list.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";

type Item = { count: number; id: number; text: string };

const REORDER = {
  anchor: (item: Item) => String(item.id),
  header: "Order",
  path: (item: Item) => `/things/${item.id}`,
};

const ITEMS: Item[] = [
  { count: 3, id: 1, text: "First" },
  { count: 5, id: 2, text: "Second" },
];

const COLUMNS: readonly TableColumn<Item>[] = parentCountColumns({
  childCount: (item) => item.count,
  childHeader: "Uses",
  detailHref: (item) => `/things/${item.id}`,
  label: (item) => item.text,
  labelHeader: "Name",
});

const childSection = (items: Item[]): string =>
  String(
    orderedChildSection({
      addAction: "/parent/1/things",
      addFormHtml: '<label>Text<input name="text"></label>',
      addFormId: "add-thing",
      addLabel: "Add thing",
      countHeader: "Uses",
      counts: new Map([[1, 3]]),
      emptyText: "No things yet",
      heading: "Things",
      items,
      labelHeader: "Thing",
      reorder: REORDER,
    }),
  );

const listPage = (items: Item[], error?: string): string =>
  reorderableListPage({
    addFormHtml: '<label>Name<input name="name"></label>',
    addLabel: "Add thing",
    addLayout: { layout: "inline" },
    columns: COLUMNS,
    emptyText: "Nothing here",
    error,
    items,
    newFormId: "new-thing",
    reorder: REORDER,
    route: "questions",
    session: OWNER_SESSION,
    title: "Things",
  });

describe("reorder list components", () => {
  beforeAll(setupAdminPageTest);

  it("chooses the exact empty note or supplied present renderer", () => {
    expect(
      String(itemsOrEmptyNote([], <em>Empty</em>, () => <strong>Rows</strong>)),
    ).toBe("<p><em>Empty</em></p>");
    expect(
      String(
        itemsOrEmptyNote(ITEMS, "Empty", (items) => (
          <strong>{items.map((item) => item.text).join(" + ")}</strong>
        )),
      ),
    ).toBe("<strong>First + Second</strong>");
  });

  it("renders the ordered child section empty state and add form", () => {
    using _env = withEnv({ READ_ONLY_FROM: undefined });
    const html = childSection([]);
    expectIncludesAll(html, [
      "<h2>Things</h2>",
      'action="/parent/1/things"',
      'id="add-thing"',
      "Add thing",
      "<p><em>No things yet</em></p>",
    ]);
  });

  it("renders linked count rows and boundary-aware moves when writable", () => {
    using _env = withEnv({ READ_ONLY_FROM: undefined });
    const html = childSection(ITEMS);

    expectIncludesAll(html, [
      '<th class="col-reorder"></th><th>Thing</th><th class="col-quantity">Uses</th>',
      '<a href="/things/1/edit">First</a>',
      '<td class="col-quantity">3</td>',
      '<td class="col-quantity">0</td>',
      '<tbody data-sortable="">',
      'data-sortable-anchor="1" data-sortable-handle data-sortable-path="/things/1"',
      'action="/things/1/move-after"',
      '<input name="anchor" type="hidden" value="2">',
    ]);
    assert(!html.includes('action="/things/1/move-before"'));
    expectIncludesAll(html, [
      'action="/things/2/move-before"',
      '<input name="anchor" type="hidden" value="1">',
    ]);
    assert(!html.includes('action="/things/2/move-after"'));
  });

  it("keeps count rows but removes add form, links, and moves when read-only", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = childSection(ITEMS);

    expectIncludesAll(html, [
      "<h2>Things</h2>",
      "<td>First</td>",
      '<td class="col-quantity">0</td>',
    ]);
    assert(!html.includes('id="add-thing"'));
    assert(!html.includes('href="/things/1/edit"'));
    assert(!html.includes('class="col-reorder"'));
    assert(!html.includes("/move-"));
    assert(!html.includes("data-sortable"));
  });

  it("renders the writable list page form, empty note, error, and guide", () => {
    using _env = withEnv({ READ_ONLY_FROM: undefined });
    const html = listPage([], "Name is required");

    expectIncludesAll(html, [
      "Name is required",
      '<form action="/admin/questions" autocomplete="off" method="POST" id="new-thing" class="inline">',
      '<label>Name<input name="name"></label>',
      "Add thing",
      "<p><em>Nothing here</em></p>",
      'href="/admin/guide#questions"',
      "<span>Checkout questions guide</span>",
    ]);
  });

  it("renders populated list rows through the declared columns and routes", () => {
    using _env = withEnv({ READ_ONLY_FROM: undefined });
    const html = listPage(ITEMS);

    expectIncludesAll(html, [
      '<th>Name</th><th class="col-quantity">Uses</th>',
      '<a href="/things/1">First</a>',
      '<td class="col-quantity">3</td>',
      'action="/things/1/move-after"',
      'action="/things/2/move-before"',
      'data-sortable-path="/things/2"',
    ]);
    assert(!html.includes("Nothing here"));
  });

  it("hides list-page create and reorder forms when read-only", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = listPage([ITEMS[0]!]);

    expectIncludesAll(html, [
      '<a href="/things/1">First</a>',
      "Checkout questions guide",
    ]);
    assert(!html.includes('id="new-thing"'));
    assert(!html.includes("Add thing"));
    assert(!html.includes('class="col-reorder"'));
    assert(!html.includes("/move-"));
  });
});
