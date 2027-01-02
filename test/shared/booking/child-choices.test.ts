import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  childChoicesFromForm,
  EMPTY_CHILD_CHOICES,
} from "#booking/child-choices.ts";
import { FormParams } from "#shared/forms/data.ts";

describe("childChoicesFromForm", () => {
  it("returns empty choices when the form has no child fields", () => {
    const form = new FormParams({ email: "a@b.com", quantity1: "2" });
    expect(childChoicesFromForm(form)).toEqual(EMPTY_CHILD_CHOICES);
  });

  it("parses child quantities and trimmed custom prices per parent and child", () => {
    const form = new FormParams({
      childPrice1_9: " 25.50 ",
      childPrice2_11: "15",
      childQty1_9: "2",
      childQty1_10: "1",
    });

    const choices = childChoicesFromForm(form);
    expect([...choices.keys()]).toEqual([1, 2]);
    expect([...(choices.get(1) ?? [])]).toEqual([
      [9, { priceRaw: "25.50", quantity: 2 }],
      [10, { quantity: 1 }],
    ]);
    expect([...(choices.get(2) ?? [])]).toEqual([
      [11, { priceRaw: "15", quantity: 0 }],
    ]);
  });

  it("ignores zero, malformed, and non-matching child keys", () => {
    const form = new FormParams({
      childPrice1_bad: "10",
      childPriceNoSep: "10",
      childQty_9: "1",
      childQty1_: "1",
      childQty1_9: "0",
      childQty1_10: "2.5",
      childQty1_11_extra: "1",
      childQtyBad_9: "1",
      childQtyNoSep: "1",
    });

    expect(childChoicesFromForm(form)).toEqual(EMPTY_CHILD_CHOICES);
  });

  it("deduplicates repeated form keys using the first submitted value", () => {
    const form = new FormParams([
      ["childQty1_9", "2"],
      ["childQty1_9", "5"],
    ]);

    expect([...(childChoicesFromForm(form).get(1) ?? [])]).toEqual([
      [9, { quantity: 2 }],
    ]);
  });
});
