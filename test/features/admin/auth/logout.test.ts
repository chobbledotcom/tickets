import { describe, it as test } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/mocks.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

describeWithEnv("server (admin logout)", { db: true }, () => {
  describe("GET /admin/logout", () => {
    test("shows confirmation page to delivery agents", async () => {
      const { cookie } = await createTestAgentSession();

      const response = await handleRequest(
        mockRequest("/admin/logout", { headers: { cookie } }),
      );

      await expectHtmlResponse(
        response,
        200,
        "Are you sure you want to log out?",
        'action="/admin/logout"',
        'method="POST"',
      );
    });
  });
});
