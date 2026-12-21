import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  parentAndChildFitGroup,
  ticketsThatFitInPool,
} from "#booking/model.ts";
import {
  PARENT_CHILD_GROUP_UNITS,
  sharedGroupCapacity,
  sharedGroupRemaining,
} from "#shared/group-capacity.ts";

/** Groups 11 and 12 belong to only one listing each. Group 13 supplies the
 * static limit. Group 14 can report free places independently of that limit. */
const limits = (group: number, value: number | undefined) =>
  new Map<number, number>([
    [11, 0],
    [12, 1],
    ...(value === undefined ? [] : [[group, value] as const]),
  ]);

const bounds = [undefined, 0, 1, 2, 3, 4, 5, 10, Number.MAX_SAFE_INTEGER];

describe("a parent and its required child in shared groups", () => {
  for (const staticCap of bounds) {
    it(`checks every free-place count with static limit ${staticCap}`, () => {
      const parent = [11, 13, 14];
      const child = [14, 12, 13];
      const caps = limits(13, staticCap);
      for (const remaining of bounds) {
        const available = limits(14, remaining);
        const pool = sharedGroupCapacity(parent, child, caps, available);
        expect(pool).toEqual({ remaining, staticCap });
        expect(sharedGroupRemaining(parent, child, available)).toBe(remaining);
        const refused =
          staticCap === 0 ||
          staticCap === 1 ||
          remaining === 0 ||
          remaining === 1;
        expect(parentAndChildFitGroup(pool)).toBe(!refused);
      }
    });
  }

  it("sells the largest whole number of pairs without any overfill", () => {
    for (const places of bounds) {
      if (places === undefined) continue;
      const pairs = ticketsThatFitInPool(places, PARENT_CHILD_GROUP_UNITS);
      expect(BigInt(pairs)).toBe(BigInt(places) / 2n);
    }
  });
});
