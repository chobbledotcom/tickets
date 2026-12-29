import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  listingQuestionIdsPart,
  listingQuestions,
  listingQuestionsPart,
  questionListings,
} from "#db/questions/queries.ts";
import { questionsOrder } from "#db/questions/tables.ts";
import {
  createOrderedQuestionPair,
  createQuestion,
  createQuestionWithAnswers,
  expectQuestionTexts,
  seedQuestionWithAndWithoutAnswers,
} from "#test/shared/db/questions/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** Two answered questions ("Q1", "Q2") and a fresh listing — the shared
 *  arrange behind the assign/replace mapping tests. */
const twoQuestionsAndListing = async () => {
  const q1 = await createQuestionWithAnswers("Q1", ["A1"]);
  const q2 = await createQuestionWithAnswers("Q2", ["A2"]);
  const listing = await createTestListing();
  return { listing, q1, q2 };
};

describeWithEnv("custom questions", { db: true }, () => {
  describe("listing-question mapping", () => {
    it("assigns questions to an listing", async () => {
      const { listing, q1, q2 } = await twoQuestionsAndListing();
      // Assign in reverse; the listing ignores assignment order and uses the
      // global question order (here creation/id order, since both are at the
      // default sort_order 0).
      await listingQuestions.setIds(listing.id, [q2.id, q1.id]);

      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expectQuestionTexts(questions, ["Q1", "Q2"]);
    });

    it("orders listing questions by the global sort_order, not assignment order", async () => {
      const { q1, q2 } = await createOrderedQuestionPair("A1", "A2");

      // Put q2 ahead of q1 globally.
      await questionsOrder.arrange({ keys: [q2.id, q1.id] });

      const listing = await createTestListing();
      await listingQuestions.setIds(listing.id, [q1.id, q2.id]);

      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expectQuestionTexts(questions, ["Q2", "Q1"]);
    });

    it("replaces listing questions on re-assignment", async () => {
      const { listing, q1, q2 } = await twoQuestionsAndListing();
      await listingQuestions.setIds(listing.id, [q1.id, q2.id]);
      await listingQuestions.setIds(listing.id, [q2.id]);

      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expect(questions).toHaveLength(1);
      expect(questions[0]!.text).toBe("Q2");
    });

    it("dedupes repeated question ids", async () => {
      const q = await createQuestionWithAnswers("Q", ["A"]);
      const listing = await createTestListing();

      await listingQuestions.setIds(listing.id, [q.id, q.id]);

      expect(await readTestPart(listingQuestionIdsPart(listing.id))).toEqual([
        q.id,
      ]);
    });

    it("includes assign-all questions for every listing", async () => {
      const q = await createQuestionWithAnswers("Universal Q", ["Yes"], {
        answerLevel: "booking",
        assignAll: true,
      });

      const listing = await createTestListing();

      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expect(questions.map((question) => question.text)).toEqual([
        "Universal Q",
      ]);
      expect(await readTestPart(listingQuestionIdsPart(listing.id))).toEqual([
        q.id,
      ]);
    });

    it("returns empty array for listing with no questions", async () => {
      const listing = await createTestListing();
      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expect(questions).toEqual([]);
    });

    it("skips questions with no answers", async () => {
      const { listing } = await seedQuestionWithAndWithoutAnswers();

      const questions = await readTestPart(listingQuestionsPart(listing.id));
      expect(questions).toHaveLength(1);
      expect(questions[0]!.text).toBe("Has answers");
    });
  });
  describe("listing question selections", () => {
    it("returns assigned question IDs", async () => {
      const q1 = await createQuestion("Q1");
      const q2 = await createQuestion("Q2");

      const listing = await createTestListing();
      await listingQuestions.setIds(listing.id, [q2.id, q1.id]);

      // Returned in the global question order, not the assignment order.
      const ids = await readTestPart(listingQuestionIdsPart(listing.id));
      expect(ids).toEqual([q1.id, q2.id]);
    });

    it("returns empty array for listing with no questions", async () => {
      const listing = await createTestListing();
      expect(await readTestPart(listingQuestionIdsPart(listing.id))).toEqual(
        [],
      );
    });
  });
  describe("questionListings.getIds", () => {
    it("returns the listings a question is assigned to", async () => {
      const q = await createQuestion("Q");
      const listing1 = await createTestListing();
      const listing2 = await createTestListing({ name: "Listing 2" });
      await listingQuestions.setIds(listing1.id, [q.id]);
      await listingQuestions.setIds(listing2.id, [q.id]);

      const ids = await questionListings.getIds(q.id);
      expect(ids.sort()).toEqual([listing1.id, listing2.id].sort());
    });

    it("returns empty array when assigned to no listings", async () => {
      const q = await createQuestion("Lonely Q");
      expect(await questionListings.getIds(q.id)).toEqual([]);
    });
  });
  describe("questionListings.setIds", () => {
    /** A question already assigned to both listings — the shared starting
     *  point for the assign/unassign tests below. */
    const seedQuestionAssignedToTwoListings = async () => {
      const q = await createQuestion("Q");
      const listing1 = await createTestListing();
      const listing2 = await createTestListing({ name: "Listing 2" });
      await questionListings.setIds(q.id, [listing1.id, listing2.id]);
      return { listing1, listing2, q };
    };

    const seedQuestionAssignedToListing = async () => {
      const q = await createQuestion("Q");
      const listing = await createTestListing();
      await questionListings.setIds(q.id, [listing.id]);
      return { listing, q };
    };

    it("assigns a question to the selected listings", async () => {
      const { listing1, listing2, q } =
        await seedQuestionAssignedToTwoListings();

      expect((await questionListings.getIds(q.id)).sort()).toEqual(
        [listing1.id, listing2.id].sort(),
      );
    });

    it("removes the question from unchecked listings", async () => {
      const { listing1, q } = await seedQuestionAssignedToTwoListings();

      await questionListings.setIds(q.id, [listing1.id]);

      expect(await questionListings.getIds(q.id)).toEqual([listing1.id]);
    });

    it("lists a listing's assigned questions in the global question order", async () => {
      const existing = await createQuestionWithAnswers("Existing", ["A"]);
      const added = await createQuestionWithAnswers("Added", ["B"]);

      const listing = await createTestListing();
      await listingQuestions.setIds(listing.id, [existing.id]);

      await questionListings.setIds(added.id, [listing.id]);

      const ids = await readTestPart(listingQuestionIdsPart(listing.id));
      expect(ids).toEqual([existing.id, added.id]);
    });

    it("does nothing when the assignment is unchanged", async () => {
      const { listing, q } = await seedQuestionAssignedToListing();

      await questionListings.setIds(q.id, [listing.id]);

      expect(await questionListings.getIds(q.id)).toEqual([listing.id]);
    });

    it("clears all listings when given an empty list", async () => {
      const { q } = await seedQuestionAssignedToListing();

      await questionListings.setIds(q.id, []);

      expect(await questionListings.getIds(q.id)).toEqual([]);
    });
  });
  describe("questionListings.getIdsByKeys", () => {
    it("maps each question to its assigned listing ids", async () => {
      const q = await createQuestion("Q");
      const l1 = await createTestListing({ name: "Alpha" });
      const l2 = await createTestListing({ name: "Beta" });
      await questionListings.setIds(q.id, [l1.id, l2.id]);

      const map = await questionListings.getIdsByKeys([q.id]);
      expect(map.get(q.id)!.sort()).toEqual([l1.id, l2.id].sort());
    });

    it("seeds an empty list for questions with no listings", async () => {
      const q = await createQuestion("Lonely");
      const map = await questionListings.getIdsByKeys([q.id]);
      expect(map.get(q.id)).toEqual([]);
    });
  });
});
