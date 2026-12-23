import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { firstOf } from "#shared/required-value.ts";
import { expectApiDeleteOk } from "#test/blackbox/api.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { activityLog, formToken } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";

const removeBeforeRecount = async <T>(
  remove: () => Promise<void>,
  request: () => Promise<T>,
): Promise<T> => {
  const db = rawDbClient();
  const restore = wrapDbClient({
    batch: () => {},
    execute: (statement) => {
      if (!statement.sql.includes("FROM attendee_answers AS attendee_answer")) {
        return null;
      }
      restore();
      return (async () => {
        await remove();
        return db.execute(statement);
      })();
    },
  });
  try {
    return await request();
  } finally {
    restore();
  }
};

describeWithEnv("blackbox > answer recalculation races", { db: true }, () => {
  for (const [action, form] of [
    ["opens the recount", null],
    ["submits without a choice", {}],
    ["submits the reset", { recalculateFields: "timesSelected" }],
  ] as const) {
    it(`answers 404 if the answer disappears as the owner ${action}`, async () => {
      const { api, app } = await openShop();
      const question = await createQuestionApi(api, {
        display_type: "select",
        text: "Size?",
      });
      const answer = firstOf(
        (await addAnswerApi(api, question.id, "Large")).answers,
        "Answer was not added",
      )[0];
      const answerPath = `${question.id}/answers/${answer.id}`;
      const url = `${ADMIN_QUESTIONS}/${answerPath}/recalculate`;
      const csrfToken = await formToken(app);
      const response = await removeBeforeRecount(
        () =>
          expectApiDeleteOk(api, `${API_QUESTIONS}/${answerPath}`, answer.text),
        () =>
          form === null
            ? app.get(url)
            : app.postRaw(url, { ...form, csrfToken }),
      );
      expect(response.status).toBe(404);
      const log = await activityLog(app);
      expect(log).toContain(
        `Answer 'Large' deleted from question ${question.id}`,
      );
      expect(log).not.toContain("selection total recalculated");
    });
  }
});
