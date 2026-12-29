import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("check-in route matching", { db: true }, () => {
  describe("route matching", () => {
    it("returns null for non-matching paths", async () => {
      const { routeCheckin } = await import("#features/checkin/routes.ts");
      const request = new Request("http://localhost/other");
      const result = await routeCheckin(request, "/other", "GET");
      expect(result).toBeNull();
    });

    it("returns null for unsupported methods", async () => {
      const { routeCheckin } = await import("#features/checkin/routes.ts");
      const request = new Request("http://localhost/checkin/tok", {
        method: "PUT",
      });
      const result = await routeCheckin(request, "/checkin/tok", "PUT");
      expect(result).toBeNull();
    });
  });
});
