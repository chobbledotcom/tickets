import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { redactPath } from "#shared/redact-path.ts";

describe("redactPath", () => {
  it("redacts ticket slugs", () => {
    expect(redactPath("/ticket/summer-concert-2024")).toBe(
      "/ticket/[redacted]",
    );
  });

  it("redacts simple ticket slugs", () => {
    expect(redactPath("/ticket/abc")).toBe("/ticket/[redacted]");
  });

  it("preserves /ticket without slug", () => {
    expect(redactPath("/ticket")).toBe("/ticket");
  });

  it("redacts numeric IDs in admin paths", () => {
    expect(redactPath("/admin/listings/123")).toBe("/admin/listings/[id]");
  });

  it("redacts multiple numeric IDs", () => {
    expect(redactPath("/admin/listings/123/attendees/456")).toBe(
      "/admin/listings/[id]/attendees/[id]",
    );
  });

  it("preserves paths without dynamic segments", () => {
    expect(redactPath("/admin")).toBe("/admin");
    expect(redactPath("/admin/listings")).toBe("/admin/listings");
    expect(redactPath("/setup")).toBe("/setup");
    expect(redactPath("/")).toBe("/");
  });

  it("preserves payment paths", () => {
    expect(redactPath("/payment/success")).toBe("/payment/success");
    expect(redactPath("/payment/webhook")).toBe("/payment/webhook");
  });

  it("redacts device ID in wallet webservice device paths", () => {
    expect(redactPath("/v1/devices/abc123/registrations/pass.com.test")).toBe(
      "/v1/devices/[redacted]/registrations/pass.com.test",
    );
  });

  it("redacts token in wallet webservice registration paths", () => {
    expect(
      redactPath("/v1/devices/abc123/registrations/pass.com.test/my-token"),
    ).toBe("/v1/devices/[redacted]/registrations/pass.com.test/[redacted]");
  });

  it("redacts token in wallet webservice pass paths", () => {
    expect(redactPath("/v1/passes/pass.com.test/my-token")).toBe(
      "/v1/passes/pass.com.test/[redacted]",
    );
  });

  it("redacts token in wallet download paths", () => {
    expect(redactPath("/wallet/abc123.pkpass")).toBe("/wallet/[redacted]");
  });

  it("redacts Google Wallet ticket tokens but keeps the route", () => {
    expect(redactPath("/gwallet/9D5F57B232")).toBe("/gwallet/[redacted]");
    expect(redactPath("/gwallet/1234567890")).toBe("/gwallet/[redacted]");
    expect(redactPath("/gwallet")).toBe("/gwallet");
  });

  it("redacts token in checkin paths", () => {
    expect(redactPath("/checkin/abc123")).toBe("/checkin/[redacted]");
  });

  it("removes the invite code from join paths", () => {
    expect(redactPath("/join/abc123_-")).toBe("/join/[redacted]");
    expect(redactPath("/join/abc123_-/")).toBe("/join/[redacted]/");
    expect(redactPath("/join")).toBe("/join");
  });

  it("handles trailing slashes with IDs", () => {
    expect(redactPath("/admin/listings/123/")).toBe("/admin/listings/[id]/");
  });

  // Regression: the live ticket route is `/t/:token`, not `/ticket/:slug`.
  // The token is the whole credential for that ticket, and it was reaching the
  // logs and the error reporter in full.
  it("redacts the token on the live ticket route", () => {
    expect(redactPath("/t/9D5F57B232")).toBe("/t/[redacted]");
  });

  it("redacts every token on a multi-ticket URL", () => {
    expect(redactPath("/t/9D5F57B232+A1B2C3D4E5")).toBe("/t/[redacted]");
  });

  it("keeps the bare ticket route, which carries no token", () => {
    expect(redactPath("/t")).toBe("/t");
  });

  it("leaves routes that only start with the same letter alone", () => {
    expect(redactPath("/terms")).toBe("/terms");
  });

  it("redacts sealed warehouse scan tokens on item and location scan routes", () => {
    expect(redactPath("/admin/stock/scan/i/AbCdEfGh12345678_-90")).toBe(
      "/admin/stock/scan/i/[redacted]",
    );
    expect(redactPath("/admin/stock/scan/l/AbCdEfGh12345678_-90")).toBe(
      "/admin/stock/scan/l/[redacted]",
    );
    expect(redactPath("/admin/stock/scan/i/12345678")).toBe(
      "/admin/stock/scan/i/[redacted]",
    );
  });
});
