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

const removeBeforeStatement = async <T>(
  sql: string,
  remove: () => Promise<void>,
  request: () => Promise<T>,
): Promise<T> => {
  const db = rawDbClient();
  const restore = wrapDbClient({
    batch: () => {},
    execute: (statement) => {
      if (!statement.sql.includes(sql)) return null;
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

describeWithEnv("blackbox > answer edit races", { db: true }, () => {
  for (const [action, page, form] of [
    ["opens the recount", "recalculate", null],
    ["submits without a choice", "recalculate", {}],
    [
      "submits the reset",
      "recalculate",
      { recalculateFields: "timesSelected" },
    ],
    ["saves an edit", "edit", { text: "XL", timesSelected: "7" }],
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
      const url = `${ADMIN_QUESTIONS}/${answerPath}/${page}`;
      const csrfToken = await formToken(app);
      const response = await removeBeforeStatement(
        page === "edit"
          ? "UPDATE answers"
          : "FROM attendee_answers AS attendee_answer",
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
      expect(log).not.toContain(`updated in question ${question.id}`);
    });
  }
});
