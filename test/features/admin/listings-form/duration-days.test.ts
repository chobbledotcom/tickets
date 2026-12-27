import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { checkedDurationDays } from "#features/admin/listings-form.ts";

describe("checkedDurationDays", () => {
  it("returns the duration, and refuses a missing one", () => {
    expect(checkedDurationDays({ durationDays: 3 })).toBe(3);
    expect(() => checkedDurationDays({ durationDays: null })).toThrow(
      "The booking duration form box holds no count",
    );
  });
});
