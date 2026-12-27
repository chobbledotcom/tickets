import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  combineRefundOutcomes,
  packByReferenceCount,
} from "#features/admin/refunds/waves.ts";
import { refs } from "./helpers.ts";

/** Three candidates named a, b, c with the given reference counts. */
const threeCandidates = (na: number, nb: number, nc: number) =>
  [refs("a", na), refs("b", nb), refs("c", nc)] as const;

describe("packByReferenceCount", () => {
  it("packs candidates into waves that stay within the budget", () => {
    const [a, b, c] = threeCandidates(2, 1, 2);

    expect(packByReferenceCount(3)([a, b, c])).toEqual([[a, b], [c]]);
  });

  it("adds the running count to the incoming size rather than multiplying it", () => {
    const a = refs("a", 1);
    const b = refs("b", 3);

    expect(packByReferenceCount(3)([a, b])).toEqual([[a], [b]]);
  });

  it("resets the running count when a new wave starts", () => {
    const [a, b, c] = threeCandidates(2, 2, 1);

    expect(packByReferenceCount(3)([a, b, c])).toEqual([[a], [b, c]]);
  });

  it("increases the running count when appending to a wave", () => {
    const [a, b, c] = threeCandidates(1, 1, 2);

    expect(packByReferenceCount(3)([a, b, c])).toEqual([[a, b], [c]]);
  });

  it("keeps candidates together while the count stays at the budget", () => {
    const [a, b, c] = threeCandidates(1, 1, 1);

    expect(packByReferenceCount(3)([a, b, c])).toEqual([[a, b, c]]);
  });

  it("gives an over-budget candidate its own wave", () => {
    const big = refs("x", 3);
    const small = refs("y", 1);

    expect(packByReferenceCount(2)([big, small])).toEqual([[big], [small]]);
  });

  it("returns no waves for an empty candidate list", () => {
    expect(packByReferenceCount(3)([])).toEqual([]);
  });
});

describe("combineRefundOutcomes", () => {
  it("prefers failed over refunded", () => {
    expect(combineRefundOutcomes(["refunded", "failed"])).toBe("failed");
  });

  it("prefers failed over withheld — one asked and was turned down", () => {
    expect(combineRefundOutcomes(["withheld", "failed"])).toBe("failed");
  });

  it("prefers withheld over refunded — not every penny went back", () => {
    expect(combineRefundOutcomes(["refunded", "withheld"])).toBe("withheld");
  });

  it("keeps a pending refund distinct when every other charge returned", () => {
    expect(combineRefundOutcomes(["refunded", "pending"])).toBe("pending");
  });

  it("keeps pending visible when a sibling stands down", () => {
    expect(combineRefundOutcomes(["pending", "withheld"])).toBe("pending");
  });

  it("is refunded only when every outcome is refunded", () => {
    expect(combineRefundOutcomes(["refunded", "refunded"])).toBe("refunded");
  });

  it("is refunded for an empty outcome list", () => {
    expect(combineRefundOutcomes([])).toBe("refunded");
  });
});
