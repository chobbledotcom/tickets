import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { records } from "#db/record-table.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createQuestion } from "#test-utils/questions/helpers.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithEnv("server (admin questions)", { db: true }, () => {
  useFeatures("questions");
  describe("GET /admin/questions/:id/delete", () => {
    it("shows delete confirmation page", async () => {
      const id = await createQuestion("To be deleted");
      const response = await adminGet(`/admin/questions/${id}/delete`);
      await expectHtmlResponse(
        response,
        200,
        "To be deleted",
        "confirmIdentifier",
      );
    });
  });

  describe("POST /admin/questions/:id/delete", () => {
    it("deletes question with correct text confirmation", async () => {
      const id = await createQuestion("Confirm Delete");
      const { response } = await adminFormPost(
        `/admin/questions/${id}/delete`,
        { confirmIdentifier: "Confirm Delete" },
      );
      await expectFlashRedirect(
        "/admin/questions",
        "Question deleted",
      )(response);

      // Verify it's gone
      const found = await records.questions.find(id);
      expect(found).toBeNull();
    });

    it("deletes a multiline question via its flattened confirmation text", async () => {
      // A question editor is a textarea, so the text can contain newlines. The
      // confirmation page (and the single-line confirm input) shows the
      // flattened "Line 1 / Line 2" form, so deletion must verify against that
      // — not the raw newline text the operator cannot type.
      const id = await createQuestion("Line 1\nLine 2");
      const { response } = await adminFormPost(
        `/admin/questions/${id}/delete`,
        { confirmIdentifier: "Line 1 / Line 2" },
      );
      await expectFlashRedirect(
        "/admin/questions",
        "Question deleted",
      )(response);

      expect(await records.questions.find(id)).toBeNull();
    });

    it("confirmation is case-insensitive", async () => {
      const id = await createQuestion("Case Test");
      const { response } = await adminFormPost(
        `/admin/questions/${id}/delete`,
        { confirmIdentifier: "case test" },
      );
      await expectFlashRedirect(
        "/admin/questions",
        "Question deleted",
      )(response);
    });

    it("rejects deletion when confirmIdentifier is missing", async () => {
      const id = await createQuestion("No Confirm");
      const { response } = await adminFormPost(
        `/admin/questions/${id}/delete`,
        {},
      );
      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining("to confirm deletion"),
        false,
      );
    });
  });
});
