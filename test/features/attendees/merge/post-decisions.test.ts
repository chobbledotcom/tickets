import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingActivityLog } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import {
  expectAnswerConflictMerged,
  expectMergeAnswer,
  submitBookingDecision,
} from "#test-utils/attendees/merge.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** The merge record on the target's listing activity log. */
const mergeLog = async (listingId: number): Promise<string> => {
  const log = (await getListingActivityLog(listingId)).find((entry) =>
    entry.message.includes("merged into"),
  );
  if (!log) throw new Error("No merge log entry was recorded");
  return log.message;
};

describeWithEnv(
  "server (admin attendees) > merge decisions",
  { db: true },
  () => {
    it("a take_source booking decision replaces the target's row", async () => {
      const { listing1, response } = await submitBookingDecision("take_source");
      expect(response.status).toBe(302);
      // The flash is a short confirmation; the replaced count is log-only.
      expectFlash(response, "Merged John Smith into Jane Doe", true);
      expect(await mergeLog(listing1.id)).toBe(
        "Customer 'John Smith' merged into 'Jane Doe'. 1 order(s) replaced",
      );
    });

    it("a source answer decision takes the source's answer and logs it", async () => {
      const { a2, listing1, response, target } =
        await expectAnswerConflictMerged(
          "Size?",
          ["first", "second"],
          "source",
          "source",
        );
      expect(response.status).toBe(302);
      await expectMergeAnswer(target.id, a2!.questionId, a2!.id);

      // The merged person is named by the name decision: the source here.
      expect(await mergeLog(listing1.id)).toBe(
        "Customer 'John Smith' merged into 'John Smith'. 1 order(s) moved. " +
          "1 answer(s) from source",
      );
    });

    it("a clear answer decision drops the answer and logs it", async () => {
      const { a1, listing1, response, target } =
        await expectAnswerConflictMerged(
          "Diet?",
          ["first", "second"],
          "clear",
          "target",
        );
      expect(response.status).toBe(302);
      await expectMergeAnswer(target.id, a1.questionId, undefined);

      // Keeping the target's name names the merged person after the target.
      expect(await mergeLog(listing1.id)).toBe(
        "Customer 'John Smith' merged into 'Jane Doe'. 1 order(s) moved. " +
          "1 answer(s) cleared",
      );
    });
  },
);
