/**
 * The pure capacity maths for a parent and one of its children that share a
 * capped group. Every surface that asks "does this combined order fit?" goes
 * through these, so an off-by-one here either oversells a group or hides a
 * listing that still has room.
 *
 * Direct unit tests, because the integration suites that exercise these run
 * only when they themselves change, and a branch that touches `types.ts` needs
 * cover that runs against it every time.
 */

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
import { byGroup } from "#test-utils/by-group-map.ts";

describe("PARENT_CHILD_GROUP_UNITS", () => {
  it("is two: the parent line and its one required child line", () => {
    // Every "how many whole orders fit?" division uses this. A different
    // number would let a pool of one spot look like it holds a whole order.
    expect(PARENT_CHILD_GROUP_UNITS).toBe(2);
  });
});

describe("sharedGroupRemaining", () => {
  it("is undefined when the two share no group at all", () => {
    expect(sharedGroupRemaining([1], [2], byGroup({ 1: 5, 2: 5 }))).toBe(
      undefined,
    );
  });

  it("is undefined when the group they share has no cap", () => {
    // An uncapped group is absent from the map, so there is no pool to contend
    // over and nothing to report.
    expect(sharedGroupRemaining([7], [7], byGroup({}))).toBe(undefined);
  });

  it("is the free spots of the one capped group they share", () => {
    expect(sharedGroupRemaining([7], [7], byGroup({ 7: 5 }))).toBe(5);
  });

  it("is the tightest of several shared capped groups", () => {
    expect(sharedGroupRemaining([7, 8], [7, 8], byGroup({ 7: 5, 8: 2 }))).toBe(
      2,
    );
  });

  it("ignores a capped group only one of them belongs to", () => {
    // The parent's own capped group is not a pool the pair contends over. A
    // check that accepted it would report a cap from a group the child never
    // takes a spot in.
    expect(sharedGroupRemaining([1, 7], [7], byGroup({ 1: 0, 7: 5 }))).toBe(5);
  });

  it("ignores the child's tighter group when it is not shared", () => {
    expect(sharedGroupRemaining([7], [7, 9], byGroup({ 7: 5, 9: 1 }))).toBe(5);
  });
});

describe("sharedGroupCapacity", () => {
  it("reports neither fact when the two share no capped group", () => {
    expect(
      sharedGroupCapacity(
        [1],
        [2],
        byGroup({ 1: 10, 2: 10 }),
        byGroup({ 1: 3 }),
      ),
    ).toEqual({ remaining: undefined, staticCap: undefined });
  });

  it("reports both facts from the one capped group they share", () => {
    expect(
      sharedGroupCapacity([7], [7], byGroup({ 7: 10 }), byGroup({ 7: 3 })),
    ).toEqual({ remaining: 3, staticCap: 10 });
  });

  it("takes each minimum from its own shared group, including zero remaining", () => {
    expect(
      sharedGroupCapacity(
        [8, 7],
        [7, 8],
        byGroup({ 7: 4, 8: 10 }),
        byGroup({ 7: 3, 8: 0 }),
      ),
    ).toEqual({ remaining: 0, staticCap: 4 });
  });

  it("takes neither fact from a tighter group only the child is in", () => {
    // The child's own tighter group must not drag the shared pool down: the
    // parent never takes a spot in it, so it caps nothing they contend over.
    expect(
      sharedGroupCapacity(
        [7],
        [7, 9],
        byGroup({ 7: 10, 9: 1 }),
        byGroup({ 7: 3, 9: 1 }),
      ),
    ).toEqual({ remaining: 3, staticCap: 10 });
  });

  it("ignores missing values in each map independently", () => {
    expect(
      sharedGroupCapacity([7, 8], [7, 8], byGroup({ 7: 4 }), byGroup({ 8: 3 })),
    ).toEqual({ remaining: 3, staticCap: 4 });
  });

  it("reports a static cap while the free spots are unknown", () => {
    // A daily child with no submitted date has no per-date remaining, so that
    // group is absent from the remaining map. The structural ceiling still
    // says whether the pair can ever fit.
    expect(
      sharedGroupCapacity([7], [7], byGroup({ 7: 1 }), byGroup({})),
    ).toEqual({ remaining: undefined, staticCap: 1 });
  });
});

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
