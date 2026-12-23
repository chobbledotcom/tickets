/**
 * Admin questions and answers JSON API: CRUD, exact snake-cased wire shapes,
 * length caps, display-type and answer-level rules, cross-question and missing
 * answer 404s, cookie+CSRF auth, and HTML-to-API parity. Role refusals,
 * missing-question 404s, malformed JSON bodies, feature-off gates, and wrong
 * delete confirmations are covered across all routes by `admin-api/roles.test.ts`,
 * `admin-api/guards.test.ts`, and `contracts/delete-confirmation.test.ts`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  expectApiDeleteOk,
  expectApiError,
  expectJson,
} from "#test/blackbox/api.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
  QuestionEnvelope,
  QuestionListEnvelope,
} from "#test/blackbox/questions/support.ts";
import {
  expectChildNotFound,
  expectRefusedApiWrites,
} from "#test/blackbox/record-pages.ts";
import { openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  followed,
  formToken,
  openSessionApi,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

const UNKNOWN_DISPLAY_TYPE =
  "Display as must be radio buttons, a select box, or free text";
const OVER_TEXTAREA_ERROR = `Question text must be ${MAX_TEXTAREA_LENGTH} characters or fewer`;
const OVER_ANSWER_ERROR = `Answer text must be ${MAX_INPUT_LENGTH} characters or fewer`;

describeWithEnv("blackbox > questions api", { db: true }, () => {
  it("reads answer totals without an extra database call on list or detail", async () => {
    const { api } = await openShop();
    const question = await createQuestionApi(api, {
      display_type: "radio",
      text: "Size?",
    });
    const readList = () => api.get(API_QUESTIONS);
    const readDetail = () => api.get(`${API_QUESTIONS}/${question.id}`);
    const emptyList = await measureWarmRequest(readList, readList);
    const emptyDetail = await measureWarmRequest(readDetail, readDetail);

    const answered = await addAnswerApi(api, question.id, "Small");
    const listed = await measureWarmRequest(readList, readList);
    const detail = await measureWarmRequest(readDetail, readDetail);
    expect(expectJson(listed.result, 200, QuestionListEnvelope)).toEqual({
      questions: [answered],
    });
    expect(expectJson(detail.result, 200, QuestionEnvelope)).toEqual({
      question: answered,
    });
    expect(listed.calls).toBe(emptyList.calls);
    expect(detail.calls).toBe(emptyDetail.calls);
  });

  it("supports question and answer JSON CRUD, wire shapes, caps, cross-question 404s, and cookie auth", async () => {
    const { api, app } = await openShop();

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
      const keptLevel = expectJson(
        await api.put(`${API_QUESTIONS}/${leveled.id}`, {
          text: `Note (${answerLevel}) updated`,
        }),
        200,
        QuestionEnvelope,
      ).question;
      expect(keptLevel.answer_level).toBe(answerLevel);
      await expectApiDeleteOk(
        api,
        `${API_QUESTIONS}/${leveled.id}`,
        keptLevel.text,
      );
    }

    const cappedText = "y".repeat(MAX_TEXTAREA_LENGTH);
    const capped = await createQuestionApi(api, {
      display_type: "select",
      text: cappedText,
    });
    expect(
      expectJson(
        await api.get(`${API_QUESTIONS}/${capped.id}`),
        200,
        QuestionEnvelope,
      ).question.text,
    ).toBe(cappedText);
    await expectApiDeleteOk(api, `${API_QUESTIONS}/${capped.id}`, cappedText);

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

    // Add two answers to the first question and one to the other.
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

    expect(
      expectJson(
        await api.get(API_QUESTIONS),
        200,
        QuestionListEnvelope,
      ).questions.map((q) => [q.text, q.answers.map((a) => a.text)]),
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
    expectApiError(
      await api.post(`${API_QUESTIONS}/${free.id}/answers`, { text: "Nope" }),
      400,
      "Free-text questions don't have answer options.",
    );
    expect(
      expectJson(
        await api.get(`${API_QUESTIONS}/${free.id}`),
        200,
        QuestionEnvelope,
      ).question.answers,
    ).toEqual([]);

    const maxAnswerText = "c".repeat(MAX_INPUT_LENGTH);
    const withMaxAnswer = await addAnswerApi(api, first.id, maxAnswerText);
    const maxAnswer = withMaxAnswer.answers[2]!;
    expect(maxAnswer.text).toBe(maxAnswerText);

    // PUT question: partial text keeps answers, radio <-> select switch, type locks, assign_all on/silent/off, refusals.
    const renamed = expectJson(
      await api.put(`${API_QUESTIONS}/${first.id}`, { text: "T-shirt size?" }),
      200,
      QuestionEnvelope,
    ).question;
    expect(renamed).toMatchObject({
      answers: [small, large, maxAnswer],
      display_type: "radio",
      text: "T-shirt size?",
    });

    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "select",
        }),
        200,
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("select");
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "radio",
        }),
        200,
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("radio");
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          display_type: "free_text",
        }),
        200,
        QuestionEnvelope,
      ).question.display_type,
    ).toBe("radio");
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${free.id}`, {
          display_type: "radio",
          text: "Still free?",
        }),
        200,
        QuestionEnvelope,
      ).question,
    ).toMatchObject({ display_type: "free_text", text: "Still free?" });

    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, { assign_all: true }),
        200,
        QuestionEnvelope,
      ).question.assign_all,
    ).toBe(true);
    // Omitting assign_all on JSON PUT preserves assign_all: true.
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, {
          text: "T-shirt size?",
        }),
        200,
        QuestionEnvelope,
      ).question.assign_all,
    ).toBe(true);
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}`, { assign_all: false }),
        200,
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
    expect(
      expectJson(
        await api.put(`${API_QUESTIONS}/${first.id}/answers/${large.id}`, {
          text: "Extra large",
        }),
        200,
        QuestionEnvelope,
      ).question.answers[1]?.text,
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

    await expectChildNotFound(api, {
      childSegment: "answers",
      error: "Answer not found",
      foreignChildId: onlyAnswer.id,
      otherParentPath: `${API_QUESTIONS}/${solo.id}`,
      parentPath: `${API_QUESTIONS}/${first.id}`,
      putBody: { text: "Nope" },
    });

    await expectApiDeleteOk(
      api,
      `${API_QUESTIONS}/${first.id}/answers/${maxAnswer.id}`,
      maxAnswerText,
    );
    expect(
      expectJson(
        await api.get(`${API_QUESTIONS}/${first.id}`),
        200,
        QuestionEnvelope,
      ).question.answers.map((a) => a.id),
    ).toEqual([small.id, large.id]);
    await expectApiDeleteOk(
      api,
      `${API_QUESTIONS}/${solo.id}/answers/${onlyAnswer.id}`,
      "Only",
    );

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
    const soloAfter = expectJson(
      await api.get(`${API_QUESTIONS}/${solo.id}`),
      200,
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
    const sessionApi = await openSessionApi(app);
    expect(
      expectJson(
        await sessionApi.get(API_QUESTIONS),
        200,
        ADMIN_API_RESOURCES.questions.listSchema,
      ).questions,
    ).toHaveLength(3);
    await expectApiDeleteOk(
      sessionApi,
      `${API_QUESTIONS}/${first.id}`,
      "T-shirt size?",
    );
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
