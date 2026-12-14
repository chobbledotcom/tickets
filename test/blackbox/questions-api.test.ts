/**
 * Admin questions and answers JSON API: CRUD, exact snake-cased wire shapes,
 * length caps, display-type and answer-level rules, cross-question and missing
 * answer 404s, cookie+CSRF auth, and HTML-to-API parity. Role refusals,
 * missing-question 404s, malformed JSON bodies, feature-off gates, and wrong
 * delete confirmations are covered across all routes by `admin-api-roles.test.ts`,
 * `admin-api-guards.test.ts`, and `delete-confirmation.test.ts`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
  okJson,
  QuestionEnvelope,
  QuestionListEnvelope,
} from "#test/blackbox/questions-support.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import { loggedInWithFeatures, openApi } from "#test/blackbox/seed.ts";
import { activityLog, followed, formToken } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const UNKNOWN_DISPLAY_TYPE =
  "Display as must be radio buttons, a select box, or free text";
const OVER_TEXTAREA_ERROR = `Question text must be ${MAX_TEXTAREA_LENGTH} characters or fewer`;
const OVER_ANSWER_ERROR = `Answer text must be ${MAX_INPUT_LENGTH} characters or fewer`;

describeWithEnv("blackbox > questions api", { db: true }, () => {
  it("supports question and answer JSON CRUD, wire shapes, caps, cross-question 404s, and cookie auth", async () => {
    const app = await loggedInWithFeatures();
    const api = await openApi(app);

    // Empty collection returns { questions: [] }.
    const empty = await api.get(API_QUESTIONS);
    expect([empty.status, empty.body]).toEqual([200, { questions: [] }]);

    // Create radio, select, assign_all, free_text (with listing/quantity answer levels), and exact 10,240-char cap.
    const first = await createQuestionApi(api, {
      display_type: "radio",
      text: "Shirt size?",
    });
    expect(first).toEqual({
      answer_level: "booking",
      answers: [],
      assign_all: false,
      display_type: "radio",
      id: first.id,
      text: "Shirt size?",
    });

    const solo = await createQuestionApi(api, {
      assign_all: true,
      display_type: "select",
      text: "Menu choice?",
    });
    expect(solo.id).toBeGreaterThan(first.id);
    expect(solo.assign_all).toBe(true);

    const free = await createQuestionApi(api, {
      display_type: "free_text",
      text: "Anything else?",
    });
    expect(free).toMatchObject({
      answer_level: "booking",
      answers: [],
      display_type: "free_text",
    });

    for (const answerLevel of ["listing", "quantity"] as const) {
      const leveled = await createQuestionApi(api, {
        answer_level: answerLevel,
        display_type: "free_text",
        text: `Note (${answerLevel})`,
      });
      expect(leveled.answer_level).toBe(answerLevel);
      // Editing without answer_level preserves a non-booking stored answer level.
      const keptLevel = okJson(
        await api.put(`${API_QUESTIONS}/${leveled.id}`, {
          text: `Note (${answerLevel}) updated`,
        }),
        QuestionEnvelope,
      ).question;
      expect(keptLevel.answer_level).toBe(answerLevel);
      // single-assignment-ignore: API DELETE request, not a Map
      const delLeveled = await api.delete(`${API_QUESTIONS}/${leveled.id}`, {
        confirm_identifier: keptLevel.text,
      });
      expect(delLeveled.status).toBe(200);
    }

    const cappedText = "y".repeat(MAX_TEXTAREA_LENGTH);
    const capped = await createQuestionApi(api, {
      display_type: "select",
      text: cappedText,
    });
    expect(
      okJson(await api.get(`${API_QUESTIONS}/${capped.id}`), QuestionEnvelope)
        .question.text,
    ).toBe(cappedText);
    // single-assignment-ignore: API DELETE request, not a Map
    const delCapped = await api.delete(`${API_QUESTIONS}/${capped.id}`, {
      confirm_identifier: cappedText,
    });
    expect(delCapped.status).toBe(200);

    // Create refusals leave collection unchanged.
    await expectRefusedApiWrites(
      api,
      "POST",
      API_QUESTIONS,
      [
        [{ display_type: "radio" }, "text is required"],
        [{ text: "No type?" }, "display_type is required"],
        [{ display_type: "dropdown", text: "Which?" }, UNKNOWN_DISPLAY_TYPE],
        [
          { display_type: "radio", text: "x".repeat(MAX_TEXTAREA_LENGTH + 1) },
          OVER_TEXTAREA_ERROR,
        ],
        [
          { assign_all: "yes", display_type: "radio", text: "Bool?" },
          "assign_all must be a boolean",
        ],
      ],
      API_QUESTIONS,
    );

    // Add 2 answers to `first` and 1 answer to `solo` (1-answer question kills > 0 -> > 1 in list hydration).
    const withSmall = await addAnswerApi(api, first.id, "Small");
    const withBoth = await addAnswerApi(api, first.id, "Large");
    const [small, large] = [withBoth.answers[0]!, withBoth.answers[1]!];
    const withOnly = await addAnswerApi(api, solo.id, "Only");
    const onlyAnswer = withOnly.answers[0]!;

    expect(withSmall.answers).toEqual([
      {
        active: true,
        id: small.id,
        question_id: first.id,
        sort_order: 0,
        text: "Small",
        times_selected: 0,
      },
    ]);

    // Single GET and List GET verify exact snake-cased question & answer shapes in display order.
    const single = await api.get(`${API_QUESTIONS}/${first.id}`);
    expect([single.status, single.body]).toEqual([
      200,
      {
        question: {
          answer_level: "booking",
          answers: [
            {
              active: true,
              id: small.id,
              question_id: first.id,
              sort_order: 0,
              text: "Small",
              times_selected: 0,
            },
            {
              active: true,
              id: large.id,
              question_id: first.id,
              sort_order: 1,
              text: "Large",
              times_selected: 0,
            },
          ],
          assign_all: false,
          display_type: "radio",
          id: first.id,
          text: "Shirt size?",
        },
      },
    ]);

    const listed = await api.get(API_QUESTIONS);
    expect(listed.status).toBe(200);
    expect(
      v
        .parse(QuestionListEnvelope, listed.body)
        .questions.map((q) => [q.text, q.answers.map((a) => a.text)]),
    ).toEqual([
      ["Shirt size?", ["Small", "Large"]],
      ["Menu choice?", ["Only"]],
      ["Anything else?", []],
    ]);

    // Answer create refusals (blank, over 250 chars, free-text question) + exact 250-char accept.
    await expectRefusedApiWrites(
      api,
      "POST",
      `${API_QUESTIONS}/${first.id}/answers`,
      [
        [{}, "text is required"],
        [{ text: "   " }, "text is required"],
        [{ text: "x".repeat(MAX_INPUT_LENGTH + 1) }, OVER_ANSWER_ERROR],
      ],
      `${API_QUESTIONS}/${first.id}`,
    );
    const freeAnswerRefused = await api.post(
      `${API_QUESTIONS}/${free.id}/answers`,
      { text: "Nope" },
    );
    expect([freeAnswerRefused.status, freeAnswerRefused.body]).toEqual([
      400,
      { error: "Free-text questions don't have answer options." },
    ]);
    expect(
      okJson(await api.get(`${API_QUESTIONS}/${free.id}`), QuestionEnvelope)
        .question.answers,
    ).toEqual([]);

    const maxAnswerText = "c".repeat(MAX_INPUT_LENGTH);
    const withMaxAnswer = await addAnswerApi(api, first.id, maxAnswerText);
    const maxAnswer = withMaxAnswer.answers[2]!;
    expect(maxAnswer.text).toBe(maxAnswerText);

    // PUT question: partial text keeps answers, radio <-> select switch, type locks, assign_all on/silent/off, refusals.
    const renamed = okJson(
      await api.put(`${API_QUESTIONS}/${first.id}`, { text: "T-shirt size?" }),
      QuestionEnvelope,
    ).question;
    expect(renamed).toMatchObject({
      answers: [small, large, maxAnswer],
      display_type: "radio",
      text: "T-shirt size?",
    });

    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "select",
        }),
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("select");
    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "radio",
        }),
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("radio");
    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "free_text",
        }),
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("radio");
    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${free.id}`, {
          display_type: "radio",
          text: "Still free?",
        }),
        QuestionEnvelope,
      ).question,
    ).toMatchObject({ display_type: "free_text", text: "Still free?" });

    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, { assign_all: true }),
        QuestionEnvelope,
      ).question.assign_all,
    ).toBe(true);
    // Omitting assign_all on JSON PUT preserves assign_all: true.
    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          text: "T-shirt size?",
        }),
        QuestionEnvelope,
      ).question.assign_all,
    ).toBe(true);
    expect(
      okJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, { assign_all: false }),
        QuestionEnvelope,
      ).question.assign_all,
    ).toBe(false);

    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API_QUESTIONS}/${first.id}`,
      [
        [{ text: "" }, "text cannot be empty"],
        [{ display_type: "dropdown" }, UNKNOWN_DISPLAY_TYPE],
        [{ text: "x".repeat(MAX_TEXTAREA_LENGTH + 1) }, OVER_TEXTAREA_ERROR],
        [
          { answer_level: "listing" },
          "You cannot change how often a question asks. Add a new question instead.",
        ],
      ],
      `${API_QUESTIONS}/${first.id}`,
    );

    // Answer PUT rename, 250-char cap refusal, cross-question & missing answerId 404s, and DELETE.
    const renamedAns = await api.put(
      `${API_QUESTIONS}/${first.id}/answers/${large.id}`,
      { text: "Extra large" },
    );
    expect(renamedAns.status).toBe(200);
    expect(
      v.parse(QuestionEnvelope, renamedAns.body).question.answers[1]?.text,
    ).toBe("Extra large");

    await expectRefusedApiWrites(
      api,
      "PUT",
      `${API_QUESTIONS}/${first.id}/answers/${large.id}`,
      [
        [{ text: "" }, "text is required"],
        [{ text: "x".repeat(MAX_INPUT_LENGTH + 1) }, OVER_ANSWER_ERROR],
      ],
      `${API_QUESTIONS}/${first.id}`,
    );

    for (const [wrongQ, wrongA] of [
      [solo.id, large.id],
      [first.id, 999999],
    ] as const) {
      const badPut = await api.put(
        `${API_QUESTIONS}/${wrongQ}/answers/${wrongA}`,
        { text: "Nope" },
      );
      expect([badPut.status, badPut.body]).toEqual([
        404,
        { error: "Answer not found" },
      ]);
      // single-assignment-ignore: API DELETE request, not a Map
      const badDel = await api.delete(
        `${API_QUESTIONS}/${wrongQ}/answers/${wrongA}`,
        { confirm_identifier: "Nope" },
      );
      expect([badDel.status, badDel.body]).toEqual([
        404,
        { error: "Answer not found" },
      ]);
    }

    // single-assignment-ignore: API DELETE request, not a Map
    const delMax = await api.delete(
      `${API_QUESTIONS}/${first.id}/answers/${maxAnswer.id}`,
      { confirm_identifier: maxAnswerText },
    );
    expect([delMax.status, delMax.body]).toEqual([200, { status: "ok" }]);
    expect(
      okJson(
        await api.get(`${API_QUESTIONS}/${first.id}`),
        QuestionEnvelope,
      ).question.answers.map((a) => a.id),
    ).toEqual([small.id, large.id]);
    // single-assignment-ignore: API DELETE request, not a Map
    const delOnly = await api.delete(
      `${API_QUESTIONS}/${solo.id}/answers/${onlyAnswer.id}`,
      { confirm_identifier: "Only" },
    );
    expect([delOnly.status, delOnly.body]).toEqual([200, { status: "ok" }]);

    // HTML-to-API parity: HTML edit omitting answerLevel & assignAll preserves stored assign_all, display_type, and answer_level.
    const csrfToken = await formToken(app);
    const silentEdit = await app.postRaw(`${ADMIN_QUESTIONS}/${solo.id}/edit`, {
      csrfToken,
      displayType: "select",
      text: "Menu choice, changed?",
    });
    expect((await followed(app, silentEdit)).html).toContain(
      "Question updated",
    );
    const soloAfter = okJson(
      await api.get(`${API_QUESTIONS}/${solo.id}`),
      ADMIN_API_RESOURCES.questions.singleSchema,
    );
    expect(soloAfter.question).toMatchObject({
      answer_level: "booking",
      answers: [],
      assign_all: true,
      display_type: "select",
      text: "Menu choice, changed?",
    });
    expect((await app.get(ADMIN_QUESTIONS)).html).toContain(
      "Menu choice, changed?",
    );

    // Owner cookie+CSRF session works on JSON API reads (validated against CLI contract schema) and deletes.
    const sessionApi = createSessionApi(
      inProcess,
      app.cookieHeader(),
      csrfToken,
    );
    expect(
      okJson(
        await sessionApi.get(API_QUESTIONS),
        ADMIN_API_RESOURCES.questions.listSchema,
      ).questions,
    ).toHaveLength(3);
    // single-assignment-ignore: API DELETE request, not a Map
    const delFirst = await sessionApi.delete(`${API_QUESTIONS}/${first.id}`, {
      confirm_identifier: "T-shirt size?",
    });
    expect([delFirst.status, delFirst.body]).toEqual([200, { status: "ok" }]);
    expect((await api.get(`${API_QUESTIONS}/${first.id}`)).status).toBe(404);

    const logHtml = await activityLog(app);
    expectIncludesAll(logHtml, [
      `Answer 'Small' added to question ${first.id}`,
      `Answer 'Extra large' updated in question ${first.id}`,
      `Answer 'Only' deleted from question ${solo.id}`,
      "Question 'T-shirt size?' deleted",
    ]);
  });
});
