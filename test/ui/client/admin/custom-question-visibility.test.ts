import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { initQuestionVisibility } from "#src/ui/client/admin/custom-question-visibility.ts";
import {
  childQtyHtml,
  childSelectorHtml,
  namedControl,
  packageSelectorHtml,
  quantityHtml,
  soleChildHtml,
} from "#test-utils/booking-dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

const questionHtml = (listing: string) =>
  `<label class="custom-question" data-listing-ids="${listing}"><input type="text" required></label>`;

const questionState = (listing: string) => {
  const field = requireElement<HTMLElement>(
    document,
    `[data-listing-ids="${listing}"]`,
  );
  return {
    hidden: field.hidden,
    required: requireElement<HTMLInputElement>(field, "input").required,
  };
};

const ticketField = (source: string, unit: number) =>
  `<label class="custom-question" data-source="${source}" data-unit="${unit}">
     <span data-ticket-label>Ticket ${unit + 1}</span><input type="text" name="answer_${unit}">
   </label>`;

const ticketGroup = (source: string, units: number[]) =>
  `<div class="line-tickets" data-source="${source}" data-line-label="Adult" data-label="Ticket {number}: {line}">
     ${units.map((unit) => ticketField(source, unit)).join("")}
     <template>${ticketField(source, 0)}</template>
   </div>`;

const ticketStates = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".line-tickets label"),
    (field) => {
      const input = requireElement<HTMLInputElement>(field, "input");
      return {
        disabled: input.disabled,
        hidden: field.hidden,
        required: input.required,
      };
    },
  );

describe("custom question visibility", () => {
  const dom = createDomInstaller(["Event"]);
  afterEach(dom.cleanup);

  it("leaves an unscoped question alone and does not attach a change listener", () => {
    dom.installDom(
      `${quantityHtml("101", "1")}<label class="custom-question"><input type="text" required></label>`,
    );
    const quantity = namedControl("quantity101");
    using add = spy(quantity, "addEventListener");

    initQuestionVisibility();
    quantity.value = "0";
    quantity.dispatchEvent(new Event("change", { bubbles: true }));

    expect(add.calls).toEqual([]);
    expect(
      requireElement<HTMLElement>(document, ".custom-question").hidden,
    ).toBe(false);
    expect(
      requireElement<HTMLInputElement>(document, 'input[type="text"]').required,
    ).toBe(true);
  });

  const visibleTicket = { disabled: false, hidden: false, required: true };
  const hiddenTicket = { disabled: true, hidden: true, required: false };
  const lineSources: [string, string, string][] = [
    ["its own quantity", "q:101", quantityHtml("101", "2")],
    [
      "a package count times the member's fixed quantity",
      "p:3:2",
      packageSelectorHtml(["101:2"], "1"),
    ],
    [
      "a child's quantity under one parent in the cart",
      "c:101:301",
      quantityHtml("101", "1") +
        childSelectorHtml("101", childQtyHtml("101", "301", "2")),
    ],
    [
      "a sole child, which takes all of its parent's tickets",
      "c:101:301",
      quantityHtml("101", "2") +
        childSelectorHtml("101", soleChildHtml("101", "301")),
    ],
  ];

  for (const [name, source, controls] of lineSources) {
    it(`a line that takes two tickets from ${name} shows and requires two fields, and hides and disables the third`, () => {
      dom.installDom(ticketGroup(source, [0, 1, 2]) + controls);
      initQuestionVisibility();
      expect(ticketStates()).toEqual([
        visibleTicket,
        visibleTicket,
        hiddenTicket,
      ]);
    });
  }

  const hiddenCases: [string, string, string][] = [
    [
      "a child's ticket field stays hidden, disabled and optional while its parent is not in the cart",
      "c:101:301",
      quantityHtml("101", "0") +
        childSelectorHtml("101", childQtyHtml("101", "301", "2")),
    ],
    [
      "ignores an unknown data-source prefix by keeping the field hidden",
      "x:101",
      quantityHtml("101", "2"),
    ],
  ];

  for (const [name, source, controls] of hiddenCases) {
    it(name, () => {
      dom.installDom(ticketGroup(source, [0]) + controls);
      initQuestionVisibility();
      expect(ticketStates()).toEqual([hiddenTicket]);
    });
  }

  const shown = { hidden: false, required: true };
  const hidden = { hidden: true, required: false };
  const scopedCases: [string, string, string, typeof shown][] = [
    [
      "hides and de-requires a question with no active listing",
      "101",
      quantityHtml("101", "0"),
      hidden,
    ],
    [
      "shows and requires a question for a child given a positive quantity under an in-cart parent",
      "202",
      quantityHtml("101", "2") +
        childSelectorHtml("101", childQtyHtml("101", "202", "1")),
      shown,
    ],
    [
      "a child-only question stays hidden when its parent is at zero quantity",
      "202",
      quantityHtml("101", "0") +
        childSelectorHtml("101", childQtyHtml("101", "202", "1")),
      hidden,
    ],
  ];
  for (const [name, listing, controls, state] of scopedCases) {
    it(name, () => {
      dom.installDom(questionHtml(listing) + controls);
      initQuestionVisibility();
      expect(questionState(listing)).toEqual(state);
    });
  }

  const siblings = (total: string, second: string) =>
    [
      questionHtml("202"),
      questionHtml("303"),
      quantityHtml("101", total),
      childSelectorHtml(
        "101",
        childQtyHtml("101", "202", "1") + childQtyHtml("101", "303", second),
      ),
    ].join("");

  it("redistributing the quantity hides the first child's question and reveals the sibling's", () => {
    dom.installDom(siblings("1", "0"));
    initQuestionVisibility();
    expect(questionState("202")).toEqual(shown);
    expect(questionState("303")).toEqual(hidden);

    namedControl("childQty101_202").value = "0";
    const sibling = namedControl("childQty101_303");
    sibling.value = "1";
    sibling.dispatchEvent(new Event("change", { bubbles: true }));

    expect(questionState("202")).toEqual(hidden);
    expect(questionState("303")).toEqual(shown);
  });

  it("both children's questions show when each is given a positive quantity", () => {
    dom.installDom(siblings("2", "1"));
    initQuestionVisibility();
    expect(questionState("202")).toEqual(shown);
    expect(questionState("303")).toEqual(shown);
  });
});
