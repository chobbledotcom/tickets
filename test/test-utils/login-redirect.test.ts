import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  expectLoginRedirectWithReturn,
  landedAt,
} from "#test-utils/login-redirect.ts";

const redirect = (location: string, status = 302): Response =>
  new Response(null, { headers: { location }, status });

describe("the login redirect assertions", () => {
  it("landedAt parses a same-origin redirect target", () => {
    expect(landedAt(redirect("/admin?return_url=%2Fadmin", 303)).pathname).toBe(
      "/admin",
    );
  });

  it("landedAt refuses an off-site redirect target", () => {
    expect(() =>
      landedAt(
        redirect("https://evil.com/admin?return_url=%2Fadmin%2Fsettings", 303),
      ),
    ).toThrow();
  });

  it("the login redirect assertion accepts the carried page", () => {
    expectLoginRedirectWithReturn("/admin/settings")(
      redirect("/admin?return_url=%2Fadmin%2Fsettings"),
    );
  });

  it("the login redirect assertion refuses an off-site redirect", () => {
    expect(() =>
      expectLoginRedirectWithReturn("/admin/settings")(
        redirect("https://evil.com/admin?return_url=%2Fadmin%2Fsettings"),
      ),
    ).toThrow();
  });
});
