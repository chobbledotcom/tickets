import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  type LinkedItemGroup,
  type LinkedItemOption,
  LinkedItemsCheckboxes,
  type LinkedItemsMore,
  toLinkedItemOptions,
} from "#templates/components/linked-items.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const option = (
  value: string,
  overrides: Partial<LinkedItemOption> = {},
): LinkedItemOption => ({
  active: true,
  checked: false,
  label: `Label ${value}`,
  value,
  ...overrides,
});

const render = (groups: LinkedItemGroup[]): string =>
  String(LinkedItemsCheckboxes({ groups, name: "linked" }));

const moreListings: LinkedItemsMore = {
  columns: 3,
  label: (type) => `More ${type}`,
};

const moreListingsSix: LinkedItemsMore = { ...moreListings, minimum: 6 };

const renderListings = (
  options: readonly LinkedItemOption[],
  more?: LinkedItemsMore,
): string =>
  String(
    LinkedItemsCheckboxes({
      groups: [{ label: "Listings", options }],
      layout: "grid",
      ...(more !== undefined ? { more } : {}),
      name: "linked",
    }),
  );

const valuesIn = (html: string): string[] =>
  [...html.matchAll(/value="(listing:\d+)"/g)].map((match) => match[1]!);

const listings = (
  values: readonly string[],
  checked: readonly string[] = [],
): LinkedItemOption[] =>
  values.map((value) => option(value, { checked: checked.includes(value) }));

/** The listing values the grid shows at first, and the ones inside the
 *  disclosure. */
const initialAndHidden = (
  options: readonly LinkedItemOption[],
  more: LinkedItemsMore = moreListings,
): { hidden: string[]; initial: string[] } => {
  const html = renderListings(options, more);
  const moreAt = html.indexOf('<details class="linked-items-more">');
  return {
    hidden: moreAt < 0 ? [] : valuesIn(html.slice(moreAt)),
    initial: valuesIn(moreAt < 0 ? html : html.slice(0, moreAt)),
  };
};

describe("LinkedItemsCheckboxes", () => {
  test("renders one labelled checkbox row per type with the linked count", () => {
    const html = render([
      {
        label: "Listings",
        options: [option("listing:1", { checked: true }), option("listing:2")],
      },
      { label: "Groups", options: [option("group:3", { checked: true })] },
    ]);

    expectIncludesAll(html, [
      "<p><strong>Linked items (2):</strong></p>",
      '<ul class="linked-items">',
      '<li class="checkboxes"><strong>Listings:</strong>',
      '<li class="checkboxes"><strong>Groups:</strong>',
      'checked name="linked" type="checkbox" value="listing:1"',
      '<input name="linked" type="checkbox" value="listing:2"',
    ]);
  });

  test("keeps each option under its own type's row", () => {
    const html = render([
      { label: "Listings", options: [option("listing:1")] },
      { label: "Groups", options: [option("group:2")] },
    ]);

    const listingsRow = html.indexOf("<strong>Listings:</strong>");
    const listing = html.indexOf('value="listing:1"');
    const groupsRow = html.indexOf("<strong>Groups:</strong>");
    const group = html.indexOf('value="group:2"');
    expect(listingsRow).toBeGreaterThan(-1);
    expect(listing).toBeGreaterThan(listingsRow);
    expect(groupsRow).toBeGreaterThan(listing);
    expect(group).toBeGreaterThan(groupsRow);
  });

  test("renders each type as a heading above a three-column grid", () => {
    const html = String(
      LinkedItemsCheckboxes({
        groups: [
          { label: "Groups", options: [option("group:1", { checked: true })] },
          { label: "Pages", options: [option("page:2")] },
        ],
        layout: "grid",
        name: "linked",
      }),
    );

    expectIncludesAll(html, [
      "<h2>Linked items (1):</h2>",
      '<div class="linked-items-grid">',
      "<h3>Groups</h3>",
      "<h3>Pages</h3>",
      '<div class="checkboxes linked-items-options">',
      'checked name="linked" type="checkbox" value="group:1"',
    ]);
    expect(html.indexOf("<h3>Groups</h3>")).toBeLessThan(
      html.indexOf("<h3>Pages</h3>"),
    );
  });

  test("renders a custom heading and note and keeps the listed order", () => {
    const html = String(
      LinkedItemsCheckboxes({
        groups: [
          {
            label: "Listings",
            options: [
              option("listing:3"),
              option("listing:2", { checked: true }),
              option("listing:1"),
            ],
          },
        ],
        heading: () => "Linked items",
        layout: "grid",
        name: "linked",
        note: (count) => <p>Linked to {count}.</p>,
      }),
    );

    expectIncludesAll(html, ["<h2>Linked items</h2>", "<p>Linked to 1.</p>"]);
    expect(html.indexOf('value="listing:3"')).toBeLessThan(
      html.indexOf('value="listing:2"'),
    );
    expect(html.indexOf('value="listing:2"')).toBeLessThan(
      html.indexOf('value="listing:1"'),
    );
  });

  test("shows three newest options and hides the rest behind a more link", () => {
    const options = listings([
      "listing:4",
      "listing:3",
      "listing:2",
      "listing:1",
    ]);
    const html = renderListings(options, moreListings);

    expectIncludesAll(html, [
      '<details class="linked-items-more">',
      "<summary>More Listings</summary>",
    ]);
    expect(valuesIn(html)).toEqual([
      "listing:4",
      "listing:3",
      "listing:2",
      "listing:1",
    ]);
    expect(initialAndHidden(options)).toEqual({
      hidden: ["listing:1"],
      initial: ["listing:4", "listing:3", "listing:2"],
    });
  });

  test("starts with checked options then fills to a multiple of three", () => {
    expect(
      initialAndHidden(
        listings(
          ["listing:5", "listing:4", "listing:3", "listing:2", "listing:1"],
          ["listing:1"],
        ),
      ),
    ).toEqual({
      hidden: ["listing:3", "listing:2"],
      initial: ["listing:1", "listing:5", "listing:4"],
    });
  });

  test("adds no fill when the checked count is a multiple of three", () => {
    expect(
      initialAndHidden(
        listings(
          [
            "listing:6",
            "listing:5",
            "listing:4",
            "listing:3",
            "listing:2",
            "listing:1",
          ],
          ["listing:3", "listing:2", "listing:1"],
        ),
      ),
    ).toEqual({
      hidden: ["listing:6", "listing:5", "listing:4"],
      initial: ["listing:3", "listing:2", "listing:1"],
    });
  });

  test("rounds four checked options up to six", () => {
    expect(
      initialAndHidden(
        listings(
          [
            "listing:8",
            "listing:7",
            "listing:6",
            "listing:5",
            "listing:4",
            "listing:3",
            "listing:2",
            "listing:1",
          ],
          ["listing:4", "listing:3", "listing:2", "listing:1"],
        ),
      ),
    ).toEqual({
      hidden: ["listing:6", "listing:5"],
      initial: [
        "listing:4",
        "listing:3",
        "listing:2",
        "listing:1",
        "listing:8",
        "listing:7",
      ],
    });
  });

  test("shows no more link when a type has at most three options", () => {
    const options = listings(["listing:3", "listing:2", "listing:1"]);
    const html = renderListings(options, moreListings);

    expect(html).not.toContain("<details");
    expect(html).not.toContain("More Listings");
    expect(initialAndHidden(options)).toEqual({
      hidden: [],
      initial: ["listing:3", "listing:2", "listing:1"],
    });
  });

  test("uses six as the smallest first block", () => {
    expect(
      initialAndHidden(
        listings([
          "listing:7",
          "listing:6",
          "listing:5",
          "listing:4",
          "listing:3",
          "listing:2",
          "listing:1",
        ]),
        moreListingsSix,
      ),
    ).toEqual({
      hidden: ["listing:1"],
      initial: [
        "listing:7",
        "listing:6",
        "listing:5",
        "listing:4",
        "listing:3",
        "listing:2",
      ],
    });
  });

  test("gives each label and checkbox the full title", () => {
    const title = "A very long listing title that truncates";
    const html = renderListings([option("listing:2", { label: title })]);

    expectIncludesAll(html, [
      `<span class="linked-item-title" title="${title}">`,
      '<label><input name="linked" type="checkbox" value="listing:2"',
    ]);
  });

  test("renders the leading control under the only grid heading", () => {
    const html = String(
      LinkedItemsCheckboxes({
        groups: [{ label: "Groups", options: [option("group:1")] }],
        layout: "grid",
        leading: (
          <label>
            <input name="all" type="checkbox" />
            All
          </label>
        ),
        name: "linked",
      }),
    );

    const heading = html.indexOf("<h3>Groups</h3>");
    const leading = html.indexOf('name="all"');
    const firstOption = html.indexOf('name="linked"');
    expect(leading).toBeGreaterThan(heading);
    expect(firstOption).toBeGreaterThan(leading);
  });

  test("renders a single populated type as one line without a list", () => {
    const html = render([
      {
        label: "Listings",
        options: [option("listing:1", { checked: true }), option("listing:2")],
      },
      { label: "Groups", options: [] },
    ]);

    assertStringIncludes(
      html,
      '<fieldset class="checkboxes"><strong>Linked listings:</strong>',
    );
    assert(!html.includes("<ul"));
    assert(!html.includes("Linked items"));
    assert(!html.includes("Groups"));
  });

  test("sorts deactivated options last and renders them muted", () => {
    const html = render([
      {
        label: "Listings",
        options: [
          option("listing:1", { active: false, label: "Old listing" }),
          option("listing:2", { label: "Live listing" }),
        ],
      },
      { label: "Groups", options: [option("group:3")] },
    ]);

    const live = html.indexOf('value="listing:2"');
    const old = html.indexOf('value="listing:1"');
    expect(live).toBeGreaterThan(-1);
    expect(old).toBeGreaterThan(live);
    assertStringIncludes(
      html,
      '<label class="muted"><input name="linked" type="checkbox" value="listing:1"',
    );
    assert(
      !html.includes(
        '<label class="muted"><input name="linked" type="checkbox" value="listing:2"',
      ),
    );
  });

  test("disables a blocked option and shows its refusal beside it", () => {
    const html = render([
      {
        label: "Listings",
        options: [
          option("listing:1", { blocked: "Clashes with the group" }),
          option("listing:2"),
        ],
      },
    ]);

    expect(html).toMatch(/<input disabled[^>]*value="listing:1"/);
    assertStringIncludes(
      html,
      '<small class="muted">Clashes with the group</small>',
    );
    expect(html).not.toMatch(/<input disabled[^>]*value="listing:2"/);
    assert(!html.includes('<small class="muted">Label listing:2</small>'));
  });

  test("sorts already-linked options to the front, keeping the rest in order", () => {
    const html = render([
      {
        label: "Listings",
        options: [
          option("listing:1"),
          option("listing:2", { checked: true }),
          option("listing:3"),
        ],
      },
    ]);

    const second = html.indexOf('value="listing:2"');
    const first = html.indexOf('value="listing:1"');
    const third = html.indexOf('value="listing:3"');
    // The checked option leads; the two unchecked keep their original order.
    expect(second).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(second);
    expect(third).toBeGreaterThan(first);
  });

  test("a linked deactivated option still leads over an unlinked active one", () => {
    const html = render([
      {
        label: "Listings",
        options: [
          option("listing:1", { label: "Live unlinked" }),
          option("listing:2", {
            active: false,
            checked: true,
            label: "Old linked",
          }),
        ],
      },
    ]);

    const linkedOld = html.indexOf('value="listing:2"');
    const unlinkedLive = html.indexOf('value="listing:1"');
    expect(linkedOld).toBeGreaterThan(-1);
    expect(unlinkedLive).toBeGreaterThan(linkedOld);
  });

  test("counts only checked options, including deactivated ones", () => {
    const html = render([
      {
        label: "Listings",
        options: [
          option("listing:1", { active: false, checked: true }),
          option("listing:2"),
        ],
      },
    ]);

    assertStringIncludes(html, "<strong>Linked listings:</strong>");
  });

  test("applies a custom heading and renders the leading control first", () => {
    const html = String(
      LinkedItemsCheckboxes({
        groups: [{ label: "Listings", options: [option("listing:1")] }],
        heading: ({ type }) => `Add ${type}:`,
        leading: (
          <label>
            <input name="all" type="checkbox" />
            All
          </label>
        ),
        name: "linked",
      }),
    );

    assertStringIncludes(html, "<strong>Add listings:</strong>");
    assert(!html.includes("Linked"));
    const leading = html.indexOf('name="all"');
    const firstOption = html.indexOf('name="linked"');
    expect(leading).toBeGreaterThan(-1);
    expect(firstOption).toBeGreaterThan(leading);
  });
});

describe("toLinkedItemOptions", () => {
  test("maps id/name/active rows and checks the selected ids", () => {
    const options = toLinkedItemOptions(
      [
        { active: true, id: 1, name: "First" },
        { active: false, id: 2, name: "Second" },
      ],
      new Set([2]),
    );

    expect(options).toEqual([
      { active: true, checked: false, label: "First", value: "1" },
      { active: false, checked: true, label: "Second", value: "2" },
    ]);
  });

  test("accepts an array of selected ids and leaves unlisted ones unchecked", () => {
    const options = toLinkedItemOptions(
      [{ active: true, id: 5, name: "Only" }],
      [],
    );

    expect(options).toEqual([
      { active: true, checked: false, label: "Only", value: "5" },
    ]);
  });
});
