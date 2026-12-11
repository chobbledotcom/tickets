import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  memberRow,
  packageSection,
} from "#test/specs/support/package-section.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";
import type { Group } from "#types";

describe("the package section helpers", () => {
  const group = { id: 7, name: "Camp Kit" } as Group;

  /** A package section as the ticket page renders it: the package's fieldset,
   * its description, one member whose row carries a nested child-selector
   * fieldset (a member that is itself a parent), and one plain member after
   * it (listing-rows.ts renders the section, child-block.ts the nested one). */
  const pageWithNestedMemberRow = (): string =>
    "<main>" +
    '<fieldset class="package-section" data-package-section="7">' +
    "<legend>Camp Kit</legend>" +
    '<div class="prose"><p>Everything for camp. <img src="/image/kit.webp" alt="Kit"></p></div>' +
    '<div class="ticket-row package-member">' +
    '<img src="/image/bedroll.webp" alt="Bedroll">' +
    '<label>Tent <span class="package-member-qty">&times;1</span></label>' +
    "<p>Tent words</p>" +
    '<fieldset class="child-selector" data-parent-id="12">' +
    "<legend>Choose your tent</legend>" +
    '<label class="child-option"><input type="checkbox">Green tent</label>' +
    "</fieldset>" +
    "</div>" +
    '<div class="ticket-row package-member">' +
    '<label>Lantern <span class="package-member-qty">&times;2</span></label>' +
    "</div>" +
    "</fieldset>" +
    "</main>";

  const section = packageSection({ html: pageWithNestedMemberRow() }, group);

  /** The label markup the page renders inside a member's row, spelled the way
   * the page spells the member's name. */
  const memberLabel = (label: string, qty: number): string =>
    `<label>${label} <span class="package-member-qty">&times;${qty}</span></label>`;

  const tentWords = "Tent ×1 Tent words Choose your tent Green tent";
  const expectRow = (
    from: Element,
    member: string,
    words: string,
    pictures: string[],
  ): void => {
    const row = memberRow(from, member);
    expect(pageText(row)).toBe(words);
    expect(
      Array.from(row.querySelectorAll("img"), (image) =>
        image.getAttribute("alt"),
      ),
    ).toEqual(pictures);
  };

  it("reads only the named section", () => {
    const page = {
      html: pageWithNestedMemberRow().replace(
        "</main>",
        "<fieldset data-package-section='8'><legend>Other kit</legend></fieldset></main>",
      ),
    };
    const words = pageText(packageSection(page, group));
    expect(words).toContain("Camp Kit");
    expect(words).not.toContain("Other kit");
  });

  it("keeps the rows that follow a member's nested fieldset inside", () => {
    expect(pageText(section)).toContain("Lantern ×2");
  });

  it("reads a section that holds no nested fieldset", () => {
    const page =
      '<fieldset class="package-section" data-package-section="7">' +
      "<legend>Camp Kit</legend>" +
      '<div class="ticket-row package-member">' +
      '<label>Tent <span class="package-member-qty">&times;1</span></label>' +
      "</div>" +
      "</fieldset>";
    expect(pageText(packageSection({ html: page }, group))).toBe(
      "Camp Kit Tent ×1",
    );
  });

  it("fails loudly when the page shows no section for the package", () => {
    expect(() => packageSection({ html: "<main></main>" }, group)).toThrow(
      "shows no section for the package Camp Kit",
    );
  });

  it("fails loudly when the page never closes the section", () => {
    const page =
      '<fieldset class="package-section" data-package-section="7">' +
      "<legend>Camp Kit</legend><fieldset><legend>Member</legend></fieldset>";
    expect(() => packageSection({ html: page }, group)).toThrow(
      "leaves the package Camp Kit's section open",
    );
  });

  it("reads the picture and child selector from one member's own row", () => {
    expectRow(section, "Tent", tentWords, ["Bedroll"]);
  });

  it("leaves the preceding member's picture out of the last row", () => {
    expectRow(section, "Lantern", "Lantern ×2", []);
  });

  it("reads a member name the page escapes, like Bed & Breakfast", () => {
    const page =
      '<fieldset class="package-section" data-package-section="7">' +
      "<legend>Camp Kit</legend>" +
      '<div class="ticket-row package-member">' +
      '<img src="/image/b.webp" alt="Bedroll">' +
      // The page spells the name escaped (listing-rows.ts escapeHtml).
      memberLabel("Bed &amp; Breakfast", 1) +
      "</div>" +
      "</fieldset>";
    expectRow(
      packageSection({ html: page }, group),
      "Bed & Breakfast",
      "Bed & Breakfast ×1",
      ["Bedroll"],
    );
  });

  it("fails loudly when the member's label sits outside any row", () => {
    const rowless = pageWithNestedMemberRow().replace(
      '<div class="ticket-row package-member">',
      "",
    );
    expect(() =>
      memberRow(packageSection({ html: rowless }, group), "Tent"),
    ).toThrow("renders Tent outside a row");
  });

  it("does not count a picture hoisted above the rows as the row's own", () => {
    // The regression the row slice exists to catch: the member's picture
    // rendered at the top of the section, outside its row, once passed.
    const hoisted = pageWithNestedMemberRow()
      .replace(
        '<div class="ticket-row package-member">' +
          '<img src="/image/bedroll.webp" alt="Bedroll">',
        '<div class="ticket-row package-member">',
      )
      .replace(
        "<legend>Camp Kit</legend>",
        "<legend>Camp Kit</legend>" +
          '<img src="/image/bedroll.webp" alt="Bedroll">',
      );
    expectRow(packageSection({ html: hoisted }, group), "Tent", tentWords, []);
  });

  it("fails loudly when the section shows no row for the member", () => {
    expect(() => memberRow(section, "Stove")).toThrow("shows no row for Stove");
  });
});
