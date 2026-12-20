import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { mockRequest } from "#test-utils/request.ts";

describeWithEnv("server public > health", { db: true, triggers: true }, () => {
  describe("GET /health", () => {
    it("returns a plain liveness reply by default", async () => {
      const response = await handleRequest(mockRequest("/health"));
      expect(response.status).toBe(200);
      assertStringIncludes(
        response.headers.get("content-type") ?? "",
        "text/plain",
      );
      expect(await response.text()).toBe("Up :)");
    });

    it("returns build diagnostics when the request carries the debug key", async () => {
      using _env = withEnv({ DEBUG_KEY: "s3cret-diag-key" });
      await assertJson(
        handleRequest(
          mockRequest("/health", {
            headers: { "x-debug-key": "s3cret-diag-key" },
          }),
        ),
        200,
        (json) => {
          // The dynamic, meaningful field: a parseable server timestamp.
          expect(typeof json.serverTime).toBe("string");
          expect(Number.isNaN(Date.parse(json.serverTime))).toBe(false);
          // Build markers are present (empty strings in a dev/test build).
          expect(json).toHaveProperty("commit");
          expect(json).toHaveProperty("buildTimestamp");
          // Never leaks the liveness text into the diagnostics payload.
          expect(json).not.toHaveProperty("status");
        },
      );
    });

    it("ignores a wrong debug key and stays on plain liveness", async () => {
      using _env = withEnv({ DEBUG_KEY: "s3cret-diag-key" });
      const response = await handleRequest(
        mockRequest("/health", { headers: { "x-debug-key": "wrong" } }),
      );
      expect(await response.text()).toBe("Up :)");
    });

    it("ignores the debug header when DEBUG_KEY is unset", async () => {
      // Without DEBUG_KEY configured, no header can unlock diagnostics.
      const response = await handleRequest(
        mockRequest("/health", { headers: { "x-debug-key": "anything" } }),
      );
      expect(await response.text()).toBe("Up :)");
    });

    it("allows only GET on /health", async () => {
      const response = await awaitTestRequest("/health", {
        data: {},
        method: "POST",
      });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    });
  });
});
