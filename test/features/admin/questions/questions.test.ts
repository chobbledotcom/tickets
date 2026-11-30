import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { records } from "#db/record-table.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import {
  expectFlash,
  expectFlashRedirect,
  expectHtmlResponse,
  expectIncludesAll,
  expectStatus,
  testRequiresAuth,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { awaitTestRequest } from "#test-utils/mocks.ts";
import { addAnswer, createQuestion } from "#test-utils/questions/helpers.ts";
import {
  adminFormPost,
  adminGet,
  createTestManagerSession,
} from "#test-utils/session.ts";
import {
  enableFeature,
  storedFeatureEnabled,
  withFeatureWriteFailure,
} from "#test-utils/settings.ts";

describeWithEnv("server (admin questions)", { db: true }, () => {
  describe("GET /admin/questions", () => {
    testRequiresAuth("/admin/questions");

    test("returns 403 for non-owner", async () => {
      const response = await awaitTestRequest("/admin/questions", {
        cookie: await createTestManagerSession(),
      });
      expectStatus(403)(response);
    });

    test("shows empty questions list", async () => {
      const response = await adminGet("/admin/questions");
      await expectHtmlResponse(
        response,
        200,
        "<title>Custom questions</title>",
        "No custom questions yet.",
      );
    });

    test("shows questions when present", async () => {
      await createQuestion("Favorite color?");
      const response = await adminGet("/admin/questions");
      await expectHtmlResponse(response, 200, "Questions", "Favorite color?");
    });

    test("shows a Listings cell titled with the assigned listing names", async () => {
      const qId = await createQuestion("Listings column?");
      const listing = await createTestListing({ name: "Gala Night" });
      const { questionListings } = await import("#db/questions/queries.ts");
      await questionListings.setIds(qId, [listing.id]);

      const response = await adminGet("/admin/questions");
      const body = await response.text();
      assertStringIncludes(body, 'title="Gala Night"');
    });
  });

  describe("POST /admin/questions", () => {
    testRequiresAuth("/admin/questions", {
      body: { displayType: "radio" as const, text: "Test?" },
      method: "POST",
    });

    test("creates question and redirects", async () => {
      const id = await createQuestion("What size?");
      expect(id).toBeGreaterThan(0);
      expect(await storedFeatureEnabled("questions")).toBe(true);
      // The creation lands in the activity log with the row's kind and name.
      assertArrayIncludes(await activityMessages(), [
        "Question 'What size?' created",
      ]);
    });

    test("does not enable Questions for an invalid create", async () => {
      await setAdminFeatureEnabled("questions", false);
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "radio",
        text: "",
      });
      response.body?.cancel();
      expect(await storedFeatureEnabled("questions")).toBe(false);
    });

    test("does not create a question when enabling the feature fails", async () => {
      await enableFeature("questions");
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost("/admin/questions", {
            displayType: "radio",
            text: "Hidden?",
          });
        }),
      ).rejects.toThrow("feature enable failed");
      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      expect(await getAllQuestionsWithAnswers()).toEqual([]);
    });

    test("redirects to the new question's detail page", async () => {
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "radio" as const,
        text: "Redirect target?",
      });
      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      const questions = await getAllQuestionsWithAnswers();
      const found = questions.find((q) => q.text === "Redirect target?")!;
      await expectFlashRedirect(
        `/admin/questions/${found.id}`,
        "Question created",
      )(response);
    });

    test("rejects empty text", async () => {
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "radio" as const,
        text: "",
      });
      // Invalid create bounces back to the questions list with the error flash;
      // the redirect target must be the real path, not an empty string.
      await expectFlashRedirect(
        "/admin/questions",
        expect.stringContaining("Question text is required"),
        false,
      )(response);
    });

    test("requires a display type", async () => {
      // Omitting display_type entirely exercises the field's `required: true`:
      // without it the field-level check is skipped and the picklist validator
      // reports a different message.
      const { response } = await adminFormPost("/admin/questions", {
        text: "No display type?",
      });
      await expectFlashRedirect(
        "/admin/questions",
        expect.stringContaining("Display as is required"),
        false,
      )(response);
    });

    test("creates select questions", async () => {
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "select" as const,
        text: "Choose one?",
      });
      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      const question = (await getAllQuestionsWithAnswers()).find(
        (q) => q.text === "Choose one?",
      );
      expect(question?.displayType).toBe("select");
      await expectFlashRedirect(
        `/admin/questions/${question!.id}`,
        "Question created",
      )(response);
    });

    test("rejects unsupported display types", async () => {
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "dropdown",
        text: "Choose one?",
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining(
          "Display as must be radio buttons, a select box, or free text",
        ),
        false,
      );
    });

    test("rejects whitespace-only text", async () => {
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "radio" as const,
        text: "   ",
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("Question text is required"),
        false,
      );
    });

    test("rejects text longer than MAX_TEXTAREA_LENGTH server-side", async () => {
      // The browser maxlength is only a UI hint; a direct POST must not be able
      // to persist markdown beyond the cap (it would later be encrypted and
      // rendered on public booking pages).
      const { MAX_TEXTAREA_LENGTH } = await import("#shared/limits.ts");
      const { response } = await adminFormPost("/admin/questions", {
        displayType: "radio" as const,
        text: "a".repeat(MAX_TEXTAREA_LENGTH + 1),
      });
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining(
          `Question text must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
        ),
        false,
      );

      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      expect(await getAllQuestionsWithAnswers()).toHaveLength(0);
    });
  });

  describe("POST /admin/questions/:id/move-after", () => {
    test("moves the question and returns to the list saying so", async () => {
      const firstId = await createQuestion("First question?");
      const secondId = await createQuestion("Second question?");

      const { response } = await adminFormPost(
        `/admin/questions/${firstId}/move-after`,
        { anchor: String(secondId) },
      );

      await expectFlashRedirect("/admin/questions", "Question moved")(response);
      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      expect(
        (await getAllQuestionsWithAnswers()).map((question) => question.text),
      ).toEqual(["Second question?", "First question?"]);
    });
  });

  describe("GET /admin/questions/:id", () => {
    testRequiresAuth("/admin/questions/1", {
      setup: async () => {
        await createQuestion("Detail question?");
      },
    });

    test("returns 404 for non-existent question", async () => {
      const response = await adminGet("/admin/questions/999");
      expectStatus(404)(response);
    });

    test("shows question detail page", async () => {
      const id = await createQuestion("What is your role?");
      const response = await adminGet(`/admin/questions/${id}`);
      await expectHtmlResponse(response, 200, "What is your role?");
    });

    test("shows answers on detail page", async () => {
      const id = await createQuestion("Pick a number");
      const answerId = await addAnswer(id, "One");
      await addAnswer(id, "Two");
      const response = await adminGet(`/admin/questions/${id}`);
      const body = await expectHtmlResponse(response, 200, "One", "Two");
      // Each answer links through to its own edit page.
      assertStringIncludes(
        body,
        `<a href="/admin/questions/${id}/answers/${answerId}/edit">One</a>`,
      );
    });
  });

  describe("POST /admin/questions/:id/edit", () => {
    testRequiresAuth("/admin/questions/1/edit", {
      body: { displayType: "radio" as const, text: "Edited" },
      method: "POST",
      setup: async () => {
        await createQuestion("Edit me");
      },
    });

    test("updates question text", async () => {
      const id = await createQuestion("Before edit");
      const { response } = await adminFormPost(`/admin/questions/${id}/edit`, {
        displayType: "radio" as const,
        text: "After edit",
      });
      await expectFlashRedirect(
        `/admin/questions/${id}`,
        "Question updated",
      )(response);

      // Verify the question was updated
      const updated = await records.questions.find(id);
      expect(updated!.text).toBe("After edit");
    });

    test("renaming a question keeps its place in the order", async () => {
      const firstId = await createQuestion("First question?");
      await createQuestion("Second question?");

      await adminFormPost(`/admin/questions/${firstId}/edit`, {
        displayType: "radio" as const,
        text: "First renamed?",
      });

      const { getAllQuestionsWithAnswers } = await import(
        "#db/questions/queries.ts"
      );
      expect(
        (await getAllQuestionsWithAnswers()).map(({ text }) => text),
      ).toEqual(["First renamed?", "Second question?"]);
    });

    test("does not update a question when enabling the feature fails", async () => {
      const question = await records.questions.insert({
        displayType: "radio",
        text: "Before?",
      });
      await enableFeature("questions");
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost(`/admin/questions/${question.id}/edit`, {
            displayType: "radio",
            text: "After?",
          });
        }),
      ).rejects.toThrow("feature enable failed");
      expect((await records.questions.find(question.id))?.text).toBe("Before?");
    });

    test("refuses empty text and keeps the display type that was chosen", async () => {
      const id = await createQuestion("Keep me");
      const { response } = await adminFormPost(`/admin/questions/${id}/edit`, {
        displayType: "select" as const,
        text: "",
      });
      const html = await expectHtmlResponse(
        response,
        400,
        "Question text is required",
      );
      expect(html).toMatch(/<option selected[^>]*value="select"/);
      expect(html).not.toMatch(/<option selected[^>]*value="radio"/);
      expect((await records.questions.find(id))?.displayType).toBe("radio");
    });

    test("refuses an unsupported display type and keeps the text that was typed", async () => {
      const id = await createQuestion("Keep me");
      const { response } = await adminFormPost(`/admin/questions/${id}/edit`, {
        displayType: "dropdown",
        text: "Typed but not saved",
      });
      const html = await expectHtmlResponse(
        response,
        400,
        "Display as must be radio buttons, a select box, or free text",
        ">Typed but not saved</textarea>",
      );
      expect(html).not.toContain(">Keep me</textarea>");
      expect((await records.questions.find(id))?.text).toBe("Keep me");
    });

    test("a refused edit still shows the answers beside the form", async () => {
      const id = await createQuestion("Keep me");
      await addAnswer(id, "First answer");
      const { response } = await adminFormPost(`/admin/questions/${id}/edit`, {
        displayType: "radio" as const,
        text: "",
      });
      await expectHtmlResponse(
        response,
        400,
        "Question text is required",
        "First answer",
      );
    });

    test("keeps a free-text question free-text, ignoring a submitted choice type", async () => {
      const q = await records.questions.insert({
        displayType: "free_text",
        text: "Notes?",
      });
      const { response } = await adminFormPost(
        `/admin/questions/${q.id}/edit`,
        { displayType: "radio" as const, text: "Notes updated" },
      );
      await expectFlashRedirect(
        `/admin/questions/${q.id}`,
        "Question updated",
      )(response);
      const updated = await records.questions.find(q.id);
      expect(updated!.displayType).toBe("free_text");
      expect(updated!.text).toBe("Notes updated");
    });

    test("does not let a choice question be converted to free-text", async () => {
      const id = await createQuestion("Colour?");
      await adminFormPost(`/admin/questions/${id}/edit`, {
        displayType: "free_text",
        text: "Colour?",
      });
      const updated = await records.questions.find(id);
      expect(updated!.displayType).toBe("radio");
    });

    test("returns 404 for non-existent question on edit", async () => {
      const { response } = await adminFormPost("/admin/questions/999/edit", {
        displayType: "radio" as const,
        text: "Updated",
      });
      expectStatus(404)(response);
    });

    test("returns 404 for a missing question even when the text is empty", async () => {
      const { response } = await adminFormPost("/admin/questions/999/edit", {
        displayType: "radio" as const,
        text: "",
      });
      expectStatus(404)(response);
    });
  });

  describe("question detail page with answer counts", () => {
    test("shows selection totals on question detail page", async () => {
      const qId = await createQuestion("Count Q");
      await addAnswer(qId, "Yes");
      await addAnswer(qId, "No");

      const response = await adminGet(`/admin/questions/${qId}`);
      const body = await response.text();
      // The answers table shows the stored selection total (0 with no bookings).
      expectIncludesAll(body, [
        '<th class="col-quantity">Times selected</th>',
        '<td class="col-quantity">0</td>',
      ]);
    });
  });
});
