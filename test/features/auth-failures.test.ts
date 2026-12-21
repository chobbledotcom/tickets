import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { authFailure } from "#routes/auth-failures.ts";

describe("authFailure", () => {
  describe("html channel", () => {
    it("not-authenticated returns 302 redirect to /admin", () => {
      const res = authFailure("html", "not-authenticated");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/admin");
    });

    it("forbidden returns 403 with Forbidden body", async () => {
      const res = authFailure("html", "forbidden");
      expect(res.status).toBe(403);
      assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
    });

    it("an owner-only refusal says only the owner account can open the page", async () => {
      const res = authFailure("html", "forbidden", "owner-only");
      expect(res.status).toBe(403);
      assertStringIncludes(await res.text(), t("auth.forbidden_owner_only"));
    });

    it("a role refusal names the account as the thing that cannot open the page", async () => {
      const res = authFailure("html", "forbidden");
      expect(res.status).toBe(403);
      assertStringIncludes(await res.text(), t("auth.forbidden_role"));
    });

    it("invalid-csrf returns 403 with Invalid CSRF token body", async () => {
      const res = authFailure("html", "invalid-csrf");
      expect(res.status).toBe(403);
      expect(await res.text()).toBe("Invalid CSRF token");
      assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
    });

    it("invalid-api-key returns 403 with the role-refusal copy", async () => {
      const res = authFailure("html", "invalid-api-key");
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(t("auth.forbidden_role"));
    });
  });

  describe("json channel", () => {
    for (const [reason, error] of [
      ["not-authenticated", "Not authenticated"],
      ["invalid-api-key", "Invalid API key"],
    ] as const) {
      it(`${reason} returns 401 with a Bearer challenge`, async () => {
        const res = authFailure("json", reason);
        expect(res.status).toBe(401);
        expect(res.headers.get("www-authenticate")).toBe(
          'Bearer realm="admin"',
        );
        expect(await res.json()).toEqual({ error });
      });
    }

    it("forbidden returns 403 JSON error", async () => {
      const res = authFailure("json", "forbidden");
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toEqual({ error: "Forbidden" });
    });

    it("invalid-csrf returns 403 JSON Forbidden", async () => {
      const res = authFailure("json", "invalid-csrf");
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toEqual({ error: "Forbidden" });
    });

    it("distinguishes a lockout from invalid credentials", async () => {
      const response = authFailure("html", "rate-limited");
      expect(response.status).toBe(429);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe(t("error.too_many_attempts"));
    });
  });
});
