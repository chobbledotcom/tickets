import { assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminMigrateRebuildPaymentsPage } from "#features/migrate/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";

describe("templates > admin migrate rebuild page", () => {
  beforeAll(setupAdminPageTest);

  it("names each row's provider field after its encoded session id", () => {
    const html = withOwnerRole(() =>
      adminMigrateRebuildPaymentsPage({
        page: [
          {
            alreadyTagged: false,
            paymentSessionId: "cs_live_a&b",
            processedAt: "2026-01-02T03:04:05Z",
            reference: "pi_123",
          },
        ],
        remaining: 1,
      }),
    );

    // The session id is URI-encoded, so a `&` or `=` in it cannot read as
    // another row's field or as a second form parameter.
    assertStringIncludes(html, 'name="providercs_live_a%26b"');
  });
});
