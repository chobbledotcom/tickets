import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { range, sum } from "#fp";
import { largestRemainderAllocation } from "#shared/largest-remainder.ts";
import { exactShares } from "./exact-shares.ts";

const expectSplit = (
  weights: number[],
  amount: number,
  caps?: number[],
  priorities?: number[],
): void => {
  const actual = largestRemainderAllocation(weights, amount, {
    ...(caps && {
      canReceive: (index: number, floor: number) => floor < caps[index]!,
    }),
    ...(priorities && { tieBreaker: (index: number) => priorities[index]! }),
  });
  expect(actual).toEqual(exactShares(weights, amount, caps, priorities));
  expect(sum(actual)).toBe(amount);
  if (caps) {
    for (const [index, value] of actual.entries()) {
      expect(value).toBeLessThanOrEqual(caps[index]!);
    }
  }
};

const expectEighths = (weights: number[]): void => {
  for (const amount of range(0, 10)) {
    expectSplit(weights, amount);
    expectSplit(weights, amount, undefined, [1, -1, -1]);
    if (amount <= 8) expectSplit(weights, amount, weights);
  }
};

describe("largestRemainderAllocation", () => {
  it("conserves three-way splits in eighths by exact rank and cart order", () => {
    // Eighths have exact binary shares, even for ties across different floors.
    for (const first of range(0, 9)) {
      for (const second of range(0, 9 - first)) {
        expectEighths([first, second, 8 - first - second]);
      }
    }
  });

  it("distinguishes near ties at the safe integer limit", () => {
    const half = 2 ** 52;
    expectSplit([half - 1, half], 1);
    expectSplit([half, half - 1], 1, undefined, [1, 0]);
    expectSplit([half / 2, half / 2], Number.MAX_SAFE_INTEGER);
  });

  it("conserves tax across ticket and modifier weights", () => {
    expectSplit([1200, 800, 450, 150, 75, 25], 267);
  });

  it("skips a larger remainder at its cap and fills the next part", () => {
    expectSplit([500, 1000], 2000, [666, 1334]);
    expectSplit([1000, 1000, 1000], 2500, [1000, 1000, 1000]);
    expectSplit([4, 1, 1], 5, [4, 1, 1], [2, 0, 1]);
  });

  it("leaves an unassignable penny out rather than exceed a cap", () => {
    const caps = [1, 2, 1];
    const allocation = largestRemainderAllocation([1, 1, 1], 5, {
      canReceive: (index, floor) => floor < caps[index]!,
    });
    expect(allocation).toEqual([1, 2, 1]);
  });

  it("returns zeros for non-positive amounts", () => {
    expect(largestRemainderAllocation([10, 20], 0)).toEqual([0, 0]);
  });

  it("returns zeros when all weights are zero", () => {
    expect(largestRemainderAllocation([0, 0], 10)).toEqual([0, 0]);
  });

  it("allocates exactly by largest remainders with index tie-breaks", () => {
    expect(largestRemainderAllocation([1000, 1000, 1000], 100)).toEqual([
      34, 33, 33,
    ]);
  });

  it("awards leftovers to the largest fractional remainders", () => {
    expect(largestRemainderAllocation([1, 1, 5], 2)).toEqual([0, 0, 2]);
  });

  it("respects allocation caps and custom tie-breaks", () => {
    expect(
      largestRemainderAllocation([2, 2], 1, {
        canReceive: (index, floor) => index === 1 || floor < 1,
        tieBreaker: (index) => -index,
      }),
    ).toEqual([0, 1]);
  });

  it("gives the extra unit to the biggest fractional share, not the biggest floor", () => {
    // weight 3 has the bigger whole share (2) but the smaller fraction (0.25);
    // weight 1 has the smaller whole share (0) but the bigger fraction (0.75),
    // so the leftover unit must go to weight 1.
    expect(largestRemainderAllocation([3, 1], 3)).toEqual([2, 1]);
  });

  it("breaks a tie using the tie-break values themselves, not their sum", () => {
    // weights 3 and 5 land on the same fractional share (0.5), so the
    // tie-break values (-3 for index 0, 2 for index 1) decide the winner:
    // -3 is the smaller value, so index 0 gets the leftover unit.
    expect(
      largestRemainderAllocation([3, 5, 2], 5, {
        tieBreaker: (index) => [-3, 2, -1][index]!,
      }),
    ).toEqual([2, 2, 1]);
  });

  it("still computes a real allocation when the total is a small positive number", () => {
    expect(largestRemainderAllocation([0.4, 0.4], 1)).toEqual([1, 0]);
  });

  it("keeps whole-money remainders exact beyond safe intermediate multiplication", () => {
    const weight = 2500000000000005;
    expect(
      largestRemainderAllocation(
        [weight, weight, weight, 2, 3],
        7125000000000019,
      ),
    ).toEqual([2375000000000005, 2375000000000005, 2375000000000004, 2, 3]);
  });

  it("returns zeros for an amount that is negative but greater than -1", () => {
    expect(largestRemainderAllocation([10, 20], -0.5)).toEqual([0, 0]);
  });

  it("never calls the tie-break or cap hooks when the amount is exactly zero", () => {
    // A zero amount must short-circuit before any per-weight logic runs, even
    // though the maths would come out to zero anyway if it didn't.
    const calls: string[] = [];
    largestRemainderAllocation([10, 20], 0, {
      canReceive: (index) => {
        calls.push(`canReceive:${index}`);
        return true;
      },
      tieBreaker: (index) => {
        calls.push(`tieBreaker:${index}`);
        return index;
      },
    });
    expect(calls).toEqual([]);
  });
});
