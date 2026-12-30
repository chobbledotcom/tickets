import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isJsonApiPath,
  isValidContentType,
  lowerContentType,
  shouldBufferRequestBody,
} from "#features/http/content-type-rules.ts";

const requestWithType = (method: string, contentType?: string): Request =>
  new Request("http://localhost/test", {
    ...(contentType === undefined
      ? {}
      : { headers: { "content-type": contentType } }),
    method,
  });

describe("isJsonApiPath", () => {
  for (const path of [
    "/admin/listing/12/scan",
    "/admin/listing/1/scan",
    "/admin/listing/1/scan-search",
    "/admin/groups/3/scan",
    "/admin/groups/3/scan-cache",
    "/admin/groups/3/scan-search",
    "/api/listings",
    "/v1/devices/one",
  ]) {
    it(`${path} is a JSON API path`, () => {
      expect(isJsonApiPath(path)).toBe(true);
    });
  }

  for (const path of [
    "/admin/listing/x/scan",
    "/admin/listing/abc/scan",
    "/admin/listing/123/edit",
    "/admin/listing//scan",
    "/payment/webhook",
    "/apis/listings",
    "/v10/devices/one",
  ]) {
    it(`${path} is not a JSON API path`, () => {
      expect(isJsonApiPath(path)).toBe(false);
    });
  }
});

describe("isValidContentType", () => {
  it("normalizes a missing content type to an empty string", () => {
    expect(lowerContentType(requestWithType("POST"))).toBe("");
  });

  it("keeps only the media type before the first parameter", () => {
    const params = "; charset=utf-8; boundary=form";
    expect(lowerContentType(requestWithType("POST", params))).toBe("");
    const request = requestWithType("POST", `Application/JSON ${params}`);
    expect(lowerContentType(request)).toBe("application/json");
  });
  it("non-POST requests need no content type", () => {
    expect(isValidContentType(requestWithType("PATCH"), "/admin/login")).toBe(
      true,
    );
  });

  it("normal middleware does not exempt the specialized scheduled route", () => {
    expect(isValidContentType(requestWithType("POST"), "/scheduled")).toBe(
      false,
    );
  });

  it("/instance/site-credentials accepts a bodyless POST", () => {
    expect(
      isValidContentType(requestWithType("POST"), "/instance/site-credentials"),
    ).toBe(true);
  });

  for (const path of [
    "/payment/webhook",
    "/sms/webhook",
    "/admin/listing/12/scan",
    "/api/listings",
    "/v1/devices/one",
  ]) {
    it(`${path} accepts JSON case-insensitively`, () => {
      expect(
        isValidContentType(
          requestWithType("POST", "Application/JSON; charset=utf-8"),
          path,
        ),
      ).toBe(true);
    });
  }

  it("JSON endpoints reject another content type", () => {
    expect(
      isValidContentType(
        requestWithType("POST", "text/plain"),
        "/payment/webhook",
      ),
    ).toBe(false);
  });

  for (const path of ["/payment/webhooks", "/sms/webhooks"]) {
    it(`${path} is not a webhook, so it rejects JSON`, () => {
      expect(
        isValidContentType(requestWithType("POST", "application/json"), path),
      ).toBe(false);
    });
  }

  it("ordinary forms accept URL-encoded content", () => {
    expect(
      isValidContentType(
        requestWithType("POST", "application/x-www-form-urlencoded"),
        "/admin/login",
      ),
    ).toBe(true);
  });

  it("ordinary forms accept multipart content", () => {
    expect(
      isValidContentType(
        requestWithType("POST", "multipart/form-data; boundary=test"),
        "/admin/login",
      ),
    ).toBe(true);
  });

  it("does not accept a media type by prefix or suffix", () => {
    for (const [path, media] of [
      ["/api/listings", "application/jsonp"],
      ["/admin/login", "multipart/form-datax"],
      ["/admin/login", "application/x-www-form-urlencoded-extra"],
      ["/admin/login", "text/application/x-www-form-urlencoded"],
    ] as const) {
      const request = requestWithType("POST", media);
      expect(isValidContentType(request, path)).toBe(false);
      expect(shouldBufferRequestBody(request)).toBe(false);
    }
  });
  it("ordinary forms reject missing content", () => {
    expect(isValidContentType(requestWithType("POST"), "/admin/login")).toBe(
      false,
    );
  });
});

describe("shouldBufferRequestBody", () => {
  it("buffers each body type read by a POST handler", () => {
    for (const contentType of [
      "application/x-www-form-urlencoded; charset=utf-8",
      "multipart/form-data; boundary=test",
      "Application/JSON; charset=utf-8",
    ]) {
      expect(
        shouldBufferRequestBody(requestWithType("POST", contentType)),
      ).toBe(true);
    }
  });

  it("does not buffer bodyless, unused, or non-POST bodies", () => {
    expect(shouldBufferRequestBody(requestWithType("POST"))).toBe(false);
    expect(shouldBufferRequestBody(requestWithType("POST", "text/plain"))).toBe(
      false,
    );
    expect(
      shouldBufferRequestBody(requestWithType("PUT", "application/json")),
    ).toBe(false);
  });
});
