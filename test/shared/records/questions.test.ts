/**
 * Non-HTTP technical invariants for `src/features/questions/record.ts` and
 * `src/features/questions/api-routes.ts`: primary-read write-mode batching for
 * answer creation and selection-total hydration under a lagging replica, plus
 * atomic SQLite transaction rollbacks when order writes, feature-enable writes,
 * or listing-link writes fail mid-request.
 */

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import {
  getAllQuestionsWithAnswers,
  getQuestionWithAnswers,
  questionListings,
} from "#db/questions/queries.ts";
import { sql } from "#db/sql.ts";
import { adminApiChildCreate } from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { adminApiTestTransport } from "#test-utils/admin-api-transport.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { withFailingOrderTrigger } from "#test-utils/db-helpers/failing-order.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import {
  recordPrimaryBatches,
  withPoisonedWrite,
} from "#test-utils/db-poison.ts";
import { withEnv } from "#test-utils/env.ts";
import { describeWithQuestions } from "#test-utils/feature-suites.ts";
import { addAnswer, createQuestion } from "#test-utils/questions/helpers.ts";
import { adminFormPost, apiRequest } from "#test-utils/session.ts";
import { withFeatureWriteFailure } from "#test-utils/settings.ts";

describeWithQuestions(
  "records > questions technical invariants",
  { db: true, triggers: true },
  () => {
    it("loads the question on the primary, so a lagging replica cannot 404 answer creation", async () => {
      const questionId = await createQuestion("Shirt size?");
      const calls = await recordPrimaryBatches(async () => {
        const answered = await adminApiChildCreate(
          adminApiTestTransport,
          ADMIN_API_RESOURCES.questions,
          "answers",
          questionId,
          { text: "Small" },
        );
        assertArrayIncludes(
          answered.question.answers.map((answer) => answer.text),
          ["Small"],
        );
      });
      const questionReads = calls.filter((call) =>
        call.sqls.some((sql) => sql.includes("FROM questions AS question")),
      );
      expect(questionReads.map((call) => call.mode)).toEqual([
        "write",
        "write",
      ]);
    });

    it("reads answer selection totals from the primary when a replica read misses a new answer", async () => {
      const questionId = await createQuestion("Shirt size?");
      const smallId = await addAnswer(questionId, "Small");
      const largeId = await addAnswer(questionId, "Large");
      using _env = withEnv({ DB_URL: "libsql://replica.test" });
      const database = getDb();
      const liveExecute = database.execute.bind(database);
      using _laggingReplica = stub(
        database,
        "execute",
        (statement: { sql: string }) =>
          statement.sql.includes("answer.times_selected")
            ? Promise.resolve(emptyResultSet())
            : liveExecute(statement as never),
      );

      await assertJson(
        apiRequest(`/api/admin/questions/${questionId}/answers`, {
          body: { text: "Medium" },
          method: "POST",
        }),
        201,
        (body) => {
          expect(body.question.answers).toEqual([
            {
              active: true,
              id: smallId,
              question_id: questionId,
              sort_order: 0,
              text: "Small",
              times_selected: 0,
            },
            {
              active: true,
              id: largeId,
              question_id: questionId,
              sort_order: 1,
              text: "Large",
              times_selected: 0,
            },
            {
              active: true,
              id: expect.any(Number),
              question_id: questionId,
              sort_order: 2,
              text: "Medium",
              times_selected: 0,
            },
          ]);
        },
      );
    });

    it("rolls back question and answer creates when the sort-order write fails", async () => {
      await withFailingOrderTrigger("questions", async () => {
        await expect(
          adminFormPost("/admin/questions", {
            displayType: "radio",
            text: "Ghost?",
          }),
        ).rejects.toThrow("order write failed");
      });
      expect(await getAllQuestionsWithAnswers()).toEqual([]);

      const questionId = await createQuestion("Sizes?");
      await withFailingOrderTrigger("answers", async () => {
        await expect(
          adminFormPost(`/admin/questions/${questionId}/answers`, {
            text: "Ghost",
          }),
        ).rejects.toThrow("order write failed");
      });
      expect((await getQuestionWithAnswers(questionId))?.answers).toEqual([]);
    });

    it("rolls back question create and edit when enabling the feature fails", async () => {
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost("/admin/questions", {
            displayType: "radio",
            text: "Hidden?",
          });
        }),
      ).rejects.toThrow("feature enable failed");
      expect(await getAllQuestionsWithAnswers()).toEqual([]);

      const questionId = await createQuestion("Before?");
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost(`/admin/questions/${questionId}/edit`, {
            displayType: "radio",
            text: "After?",
          });
        }),
      ).rejects.toThrow("feature enable failed");
      expect((await getQuestionWithAnswers(questionId))?.text).toBe("Before?");
    });

    it("rolls back assign-all when saving listing links fails", async () => {
      const listing = await createTestListing({ name: "Rollback listing" });
      const questionId = await createQuestion("Rollback assignment?");
      const failLinkInsert = withPoisonedWrite(
        (sql) => sql.includes("INSERT INTO listing_questions"),
        "link insert failed",
      );

      await expect(
        failLinkInsert(async () => {
          await adminFormPost(`/admin/questions/${questionId}/listings`, {
            assignAll: "on",
            listingIds: String(listing.id),
          });
        }),
      ).rejects.toThrow("link insert failed");

      expect((await getQuestionWithAnswers(questionId))?.assignAll).toBe(false);
      expect(await questionListings.getIds(questionId)).toEqual([]);
    });

    it("deletes dependent answers, attendee answers, and listing links when deleting a question via HTTP", async () => {
      const listing = await createTestListing({ name: "Cascade listing" });
      const questionId = await createQuestion("Cascade me?");
      const answerId = await addAnswer(questionId, "Yes");
      await questionListings.setIds(questionId, [listing.id]);
      await assertJson(
        apiRequest("/api/admin/attendees", {
          body: {
            answers: [{ answerId, questionId }],
            email: "cascade@example.com",
            lines: [{ listingId: listing.id, quantity: 1 }],
            name: "Cascade Buyer",
          },
          method: "POST",
        }),
        201,
      );

      await assertJson(
        apiRequest(`/api/admin/questions/${questionId}`, {
          body: { confirm_identifier: "Cascade me?" },
          method: "DELETE",
        }),
        200,
      );

      const db = getDb();
      expect((await db.execute(sql`SELECT id FROM answers`)).rows).toEqual([]);
      expect(
        (await db.execute(sql`SELECT attendee_id FROM attendee_answers`)).rows,
      ).toEqual([]);
      expect(await questionListings.getIds(questionId)).toEqual([]);
    });
  },
);
