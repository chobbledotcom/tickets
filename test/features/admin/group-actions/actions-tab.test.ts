import { describe } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminGet } from "#test-utils/session.ts";
import { testStatus } from "#test-utils/status-tests.ts";

describeWithEnv("the group Actions tab", { db: true }, () => {
  describe("GET /admin/groups/:id/actions", () => {
    // Not-found and unauthenticated boundaries — the story
    // `@story:catalogue.choosing-a-bulk-action-for-a-group` owns the sale-switch
    // rendering rules for a signed-in organiser on real groups.
    testStatus(404, {
      "returns 404 for a non-existent group": () =>
        adminGet("/admin/groups/999999/actions"),
    });

    testStatus(302, {
      "redirects to login when unauthenticated": () =>
        handleRequest(mockRequest("/admin/groups/1/actions")),
    });
  });
});
