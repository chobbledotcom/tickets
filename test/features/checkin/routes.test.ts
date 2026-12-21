import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("check-in route matching", { db: true }, () => {
  describe("route matching", () => {
    it("returns null for non-matching paths", async () => {
      const { routeCheckin } = await import("#routes/checkin.ts");
      const request = new Request("http://localhost/other");
      const result = await routeCheckin(request, "/other", "GET");
      expect(result).toBeNull();
    });

    it("lists both check-in methods for an unsupported method", async () => {
      const { routeCheckin } = await import("#routes/checkin.ts");
      const request = new Request("http://localhost/checkin/tok", {
        method: "PUT",
      });
      const result = await routeCheckin(request, "/checkin/tok", "PUT");
      expect(result?.status).toBe(405);
      expect(result?.headers.get("allow")).toBe("GET, POST");
    });
  });
});
