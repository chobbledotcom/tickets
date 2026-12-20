import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describeWithEnv(
  "features > public unsubscribe",
  { db: true, encryptionKey: true },
  () => {
    it("resubscribing returns to the link's own page path", async () => {
      // The token is verified by signature, so one minted in this test's
      // request context is valid for the POST's own context.
      const csrf = await withRequestContext(signCsrfToken);
      const hash = await hmacHash("reader@example.com");

      const response = await awaitTestRequest("/unsubscribe", {
        data: {
          action: "resubscribe",
          csrfToken: csrf,
          email: hash,
        },
        method: "POST",
      });

      expect(response.status).toBe(303);

      // The redirect carries the flash suffix; the page path leads it.
      const location = response.headers.get("location") ?? "";
      assertStringIncludes(
        location,
        `/unsubscribe?email=${encodeURIComponent(hash)}`,
      );
    });
  },
);
