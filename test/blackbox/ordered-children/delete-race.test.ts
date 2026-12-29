import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { openShop } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import {
  seedAnswer,
  seedAttribute,
  seedAttributeOption,
  seedQuestion,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";

/** Run `winner` after `loser` loads the child, immediately before its DELETE
 *  batch reaches the database. */
const loseDeleteRace = async <T>(
  winner: () => Promise<T>,
  loser: () => Promise<T>,
): Promise<{ lost: T; won: T }> => {
  const db = rawDbClient();
  const won = stateCell<T | null>(null);
  const restore = wrapDbClient({
    batch: () => {},
    execute: () => null,
    takeBatch: (statements, mode) => {
      if (!statements.some(({ sql }) => /^\s*DELETE\s+FROM\b/i.test(sql))) {
        return null;
      }
      restore();
      return (async () => {
        won.write(await winner());
        return db.batch(statements, mode);
      })();
    },
  });
  try {
    const lost = await loser();
    return {
      lost,
      won: requireValue(
        won.get(),
        "The winning delete did not intercept a DELETE batch.",
      ),
    };
  } finally {
    restore();
  }
};

describeWithEnv("blackbox > ordered children delete race", { db: true }, () => {
  it("answers 404 and logs once when two deletes race on an answer or attribute option", async () => {
    const { api, app } = await openShop();
    const csrfToken = await formToken(app);
    const questionId = await seedQuestion(api, "Size?");
    const apiAnswerId = await seedAnswer(api, questionId, "Small");
    const htmlAnswerId = await seedAnswer(api, questionId, "Medium");
    const attributeId = await seedAttribute(api, "Colour");
    const apiOptionId = await seedAttributeOption(api, attributeId, "Red");
    const htmlOptionId = await seedAttributeOption(api, attributeId, "Blue");

    const delApiAnswer = () =>
      api.del(`/api/admin/questions/${questionId}/answers/${apiAnswerId}`, {
        confirm_identifier: "Small",
      });
    const apiAnswer = await loseDeleteRace(delApiAnswer, delApiAnswer);
    expect(apiAnswer.won.status).toBe(200);
    expect(apiAnswer.lost.status).toBe(404);
    expect(apiAnswer.lost.body).toEqual({ error: "Answer not found" });

    const delApiOption = () =>
      api.del(`/api/admin/attributes/${attributeId}/options/${apiOptionId}`, {
        confirm_identifier: "Red",
      });
    const apiOption = await loseDeleteRace(delApiOption, delApiOption);
    expect(apiOption.won.status).toBe(200);
    expect(apiOption.lost.status).toBe(404);
    expect(apiOption.lost.body).toEqual({
      error: "Attribute option not found",
    });

    const delHtmlAnswer = () =>
      app.postRaw(
        `/admin/questions/${questionId}/answers/${htmlAnswerId}/delete`,
        { confirmIdentifier: "Medium", csrfToken },
      );
    const htmlAnswer = await loseDeleteRace(delHtmlAnswer, delHtmlAnswer);
    expect(htmlAnswer.won.status).toBe(302);
    expect(htmlAnswer.lost.status).toBe(404);

    const delHtmlOption = () =>
      app.postRaw(
        `/admin/attributes/${attributeId}/options/${htmlOptionId}/delete`,
        { confirmIdentifier: "Blue", csrfToken },
      );
    const htmlOption = await loseDeleteRace(delHtmlOption, delHtmlOption);
    expect(htmlOption.won.status).toBe(302);
    expect(htmlOption.lost.status).toBe(404);

    const entries = await activityLogEntries(app);
    expect(
      entries.filter((entry) => entry.includes("'Small' deleted from")),
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.includes("'Medium' deleted from")),
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.includes("'Red' deleted from")),
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.includes("'Blue' deleted from")),
    ).toHaveLength(1);
  });
});
