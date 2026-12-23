import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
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

    const [apiAnswerA, apiAnswerB] = await Promise.all([
      api.del(`/api/admin/questions/${questionId}/answers/${apiAnswerId}`, {
        confirm_identifier: "Small",
      }),
      api.del(`/api/admin/questions/${questionId}/answers/${apiAnswerId}`, {
        confirm_identifier: "Small",
      }),
    ]);
    expect([apiAnswerA.status, apiAnswerB.status].toSorted()).toEqual([
      200, 404,
    ]);

    const [apiOptionA, apiOptionB] = await Promise.all([
      api.del(`/api/admin/attributes/${attributeId}/options/${apiOptionId}`, {
        confirm_identifier: "Red",
      }),
      api.del(`/api/admin/attributes/${attributeId}/options/${apiOptionId}`, {
        confirm_identifier: "Red",
      }),
    ]);
    expect([apiOptionA.status, apiOptionB.status].toSorted()).toEqual([
      200, 404,
    ]);

    const [htmlAnswerA, htmlAnswerB] = await Promise.all([
      app.postRaw(
        `/admin/questions/${questionId}/answers/${htmlAnswerId}/delete`,
        { confirmIdentifier: "Medium", csrfToken },
      ),
      app.postRaw(
        `/admin/questions/${questionId}/answers/${htmlAnswerId}/delete`,
        { confirmIdentifier: "Medium", csrfToken },
      ),
    ]);
    expect([htmlAnswerA.status, htmlAnswerB.status].toSorted()).toEqual([
      302, 404,
    ]);

    const [htmlOptionA, htmlOptionB] = await Promise.all([
      app.postRaw(
        `/admin/attributes/${attributeId}/options/${htmlOptionId}/delete`,
        { confirmIdentifier: "Blue", csrfToken },
      ),
      app.postRaw(
        `/admin/attributes/${attributeId}/options/${htmlOptionId}/delete`,
        { confirmIdentifier: "Blue", csrfToken },
      ),
    ]);
    expect([htmlOptionA.status, htmlOptionB.status].toSorted()).toEqual([
      302, 404,
    ]);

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
