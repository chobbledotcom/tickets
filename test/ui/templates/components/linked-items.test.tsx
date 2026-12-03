import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  type LinkedItemGroup,
  type LinkedItemOption,
  LinkedItemsCheckboxes,
  LinkedItemsGrid,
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

  const gridCases = [
    {
      blocks: [[1, 2, 3, 4, 5, 6]],
      checked: [],
      name: "six visible choices need no disclosure",
    },
    {
      blocks: [
        [8, 1, 2, 3, 4, 5],
        [6, 7, 9, 10],
      ],
      checked: [8],
      name: "one checked choice leads and unselected choices fill to six",
    },
    {
      blocks: [
        [4, 5, 6, 7, 8, 9],
        [1, 2, 3, 10],
      ],
      checked: [4, 5, 6, 7, 8, 9],
      name: "six checked choices leave all other choices in the disclosure",
    },
    {
      blocks: [[4, 5, 6, 7, 8, 9, 10, 1, 2], [3]],
      checked: [4, 5, 6, 7, 8, 9, 10],
      name: "seven checked choices expand the first block to nine",
    },
  ];

  for (const { name, checked, blocks } of gridCases) {
    test(name, () => {
      const options = Array.from({ length: blocks.flat().length }, (_, index) =>
        option(String(index + 1), { checked: checked.includes(index + 1) }),
      );
      const html = String(
        LinkedItemsGrid({
          groups: [{ label: "Listings", options }],
          labels: {
            heading: "Linked items",
            more: (type) => `More ${type}`,
            note: (count) => `Linked to ${count}.`,
          },
          name: "linked",
        }),
      );
      const actual = html
        .split("<summary>More Listings</summary>")
        .map((part) =>
          Array.from(part.matchAll(/value="(\d+)"/g), ([, value]) =>
            Number(value),
          ),
        );
      expect(actual).toEqual(blocks);
    });
  }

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
