import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { fail, ok } from "#shared/response.ts";
import {
  expectRedirectWithFlash,
  parseFlashCookie,
} from "#test-utils/assertions/redirect.ts";

describe("ok", () => {
  it("returns a 303 redirect with success flash cookie", () => {
    const response = ok("/admin/settings", "Saved successfully", {
      formId: "settings-test",
    });

    expectRedirectWithFlash(
      "/admin/settings?form=settings-test#settings-test",
      "Saved successfully",
    )(response);
  });

  it("includes result in flash cookie when provided", () => {
    const response = ok("/admin", "Done", { result: "abc123" });
    expectRedirectWithFlash("/admin", "Done")(response);
    expect(parseFlashCookie(response).result).toBe("abc123");
  });

  it("appends additional cookie when provided", () => {
    const response = ok("/admin", "Logged in", {
      cookie: "session=abc; Path=/",
    });
    const cookies = response.headers.getSetCookie();
    const hasSession = cookies.some((c) => c.includes("session=abc"));
    expect(hasSession).toBe(true);
  });

  it("works without optional opts", () => {
    const response = ok("/admin", "Done");
    expectRedirectWithFlash("/admin", "Done")(response);
  });
});

describe("fail", () => {
  it("does not put errors or their results in cookies", async () => {
    const response = fail("/admin/settings", "Invalid input", {
      formId: "settings-test",
      result: "private",
    });
    expect(response.status).toBe(422);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).toContain("Invalid input");
  });

  it("appends additional cookie when provided", () => {
    const response = fail("/admin", "Auth failed", {
      cookie: "session=; Path=/; Max-Age=0",
    });
    const cookies = response.headers.getSetCookie();
    const hasClearedSession = cookies.some(
      (c) => c.includes("session=;") && c.includes("Max-Age=0"),
    );
    expect(hasClearedSession).toBe(true);
  });
});
