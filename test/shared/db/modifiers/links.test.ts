import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withTransaction } from "#db/client.ts";
import { setListingGroups } from "#db/groups.ts";
import {
  getModifierGroupListingIdsByModifierId,
  modifierAnswerIdsPart,
  modifierGroups,
  modifierIdsByAnswerId,
  modifierListings,
  setModifierAnswers,
} from "#features/modifiers/db.ts";
import {
  addAnswer,
  createQuestion,
} from "#test/shared/db/questions/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

describeWithEnv("db modifier links", { db: true }, () => {
  describe("setModifierListings / getModifierListingIds", () => {
    it("returns [] when the modifier has no listing links", async () => {
      expect(await modifierListings.getIds(42)).toEqual([]);
    });

    it("persists the listing links, ascending", async () => {
      await modifierListings.setIds(1, [3, 1, 2]);
      expect(await modifierListings.getIds(1)).toEqual([1, 2, 3]);
    });

    it("dedupes repeated listing ids", async () => {
      await modifierListings.setIds(1, [5, 5, 7]);
      expect(await modifierListings.getIds(1)).toEqual([5, 7]);
    });

    it("replaces the previous set", async () => {
      await modifierListings.setIds(1, [1, 2, 3]);
      await modifierListings.setIds(1, [9]);
      expect(await modifierListings.getIds(1)).toEqual([9]);
    });

    it("an empty set clears all listing links", async () => {
      await modifierListings.setIds(1, [1, 2]);
      await modifierListings.setIds(1, []);
      expect(await modifierListings.getIds(1)).toEqual([]);
    });

    it("links are scoped per modifier", async () => {
      await modifierListings.setIds(1, [1, 2]);
      await modifierListings.setIds(2, [2, 3]);
      expect(await modifierListings.getIds(1)).toEqual([1, 2]);
      expect(await modifierListings.getIds(2)).toEqual([2, 3]);
    });
  });

  describe("modifierListings.getIdsByKeys", () => {
    it("buckets listing links by modifier id, seeding [] for unlinked ids", async () => {
      await modifierListings.setIds(1, [4, 6]);
      expect(await modifierListings.getIdsByKeys([1, 2])).toEqual(
        new Map([
          [1, [4, 6]],
          [2, []],
        ]),
      );
    });

    it("a single-id lookup returns that modifier's links", async () => {
      // One id is not the empty case: the query must still run for it.
      await modifierListings.setIds(3, [5]);
      expect(await modifierListings.getIdsByKeys([3])).toEqual(
        new Map([[3, [5]]]),
      );
    });

    it("no ids short-circuits to an empty map", async () => {
      expect(await modifierListings.getIdsByKeys([])).toEqual(new Map());
    });
  });

  describe("setModifierGroups / getModifierGroupIds", () => {
    it("persists the group links, ascending and deduped", async () => {
      await modifierGroups.setIds(1, [4, 2, 4]);
      expect(await modifierGroups.getIds(1)).toEqual([2, 4]);
    });

    it("replaces the previous set, and an empty set clears it", async () => {
      await modifierGroups.setIds(1, [1, 2]);
      await modifierGroups.setIds(1, [8]);
      expect(await modifierGroups.getIds(1)).toEqual([8]);
      await modifierGroups.setIds(1, []);
      expect(await modifierGroups.getIds(1)).toEqual([]);
    });
  });

  describe("modifier answer links", () => {
    const linkedAnswers = (id: number) =>
      readTestPart(modifierAnswerIdsPart(id));
    /** A question with three answer options, returning their ids ascending
     * (answers autoincrement, so insertion order is id order). */
    const threeAnswers = async (): Promise<number[]> => {
      const question = await createQuestion("Pick a tier");
      const answers = [];
      for (const [sortOrder, text] of ["A", "B", "C"].entries()) {
        answers.push(await addAnswer(question.id, sortOrder, text));
      }
      return answers.map((answer) => answer.id);
    };

    it("returns [] when no answers point at the modifier", async () => {
      await threeAnswers();
      expect(await linkedAnswers(1)).toEqual([]);
    });

    it("points the given answers at the modifier", async () => {
      const [a, b, c] = await threeAnswers();
      await setModifierAnswers(1, [a!, c!]);
      expect(await linkedAnswers(1)).toEqual([a, c]);
      // The unselected answer is untouched.
      expect(await linkedAnswers(2)).not.toContain(b);
    });

    it("clears answers previously pointing at the modifier", async () => {
      const [a, b] = await threeAnswers();
      await setModifierAnswers(1, [a!]);
      await setModifierAnswers(1, [b!]);
      expect(await linkedAnswers(1)).toEqual([b]);
    });

    it("an empty selection clears every answer link", async () => {
      const [a, b] = await threeAnswers();
      await setModifierAnswers(1, [a!, b!]);
      await setModifierAnswers(1, []);
      expect(await linkedAnswers(1)).toEqual([]);
    });

    it("does not steal answers pointing at another modifier", async () => {
      const [a, b] = await threeAnswers();
      await setModifierAnswers(1, [a!]);
      await setModifierAnswers(2, [b!]);
      expect(await linkedAnswers(1)).toEqual([a]);
      expect(await linkedAnswers(2)).toEqual([b]);
    });

    it("modifierIdsByAnswerId maps linked answers only, omitting unlinked ones", async () => {
      // The reverse lookup resolve uses: each selected answer id → the single
      // modifier it activates. An answer with no modifier link must be absent,
      // never present with a null modifier.
      const [a, b] = await threeAnswers();
      await setModifierAnswers(7, [a!]);
      expect(await modifierIdsByAnswerId([a!, b!])).toEqual(
        new Map([[a!, [7]]]),
      );
    });
  });

  describe("getModifierGroupListingIdsByModifierId", () => {
    it("resolves group members for group-scoped modifiers, bare and in a transaction", async () => {
      // Modifier 5 is scoped to groups 11 and 12; its resolved listing ids are
      // every member of those groups.
      await modifierGroups.setIds(5, [11, 12]);
      const one = await createTestListing({ name: "Member one" });
      const two = await createTestListing({ name: "Member two" });
      await setListingGroups(one.id, [11]);
      await setListingGroups(two.id, [11, 12]);

      // The lookup's row order is not part of its contract, so compare sorted.
      const ids = await getModifierGroupListingIdsByModifierId([5, 9]);
      expect([...ids.get(5)!].sort((a, b) => a - b)).toEqual([
        one.id,
        two.id,
        two.id,
      ]);
      expect(ids.get(9)).toEqual([]);

      // The transaction variant reads the same rows through the caller's tx.
      await withTransaction(async (tx) => {
        const txIds = await getModifierGroupListingIdsByModifierId([5], tx);
        expect([...txIds.get(5)!].sort((a, b) => a - b)).toEqual([
          one.id,
          two.id,
          two.id,
        ]);
      });
    });

    it("answers an empty modifier id list with an empty map", async () => {
      expect(await getModifierGroupListingIdsByModifierId([])).toEqual(
        new Map(),
      );
    });
  });
});
