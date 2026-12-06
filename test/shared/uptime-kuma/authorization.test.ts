import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  authorizationForOrNull,
  readCustomAuthorization,
} from "#shared/uptime-kuma/authorization.ts";

describe("readCustomAuthorization", () => {
  it("answers no authorization, valid, for a missing header string", () => {
    expect(readCustomAuthorization(null)).toEqual({
      authorization: null,
      valid: true,
    });
  });

  it("answers no authorization, valid, for an empty header string", () => {
    expect(readCustomAuthorization("")).toEqual({
      authorization: null,
      valid: true,
    });
  });

  it("reads the Authorization entry from the stored headers", () => {
    expect(readCustomAuthorization('{"Authorization": "Bearer abc"}')).toEqual({
      authorization: "Bearer abc",
      valid: true,
    });
  });

  it("finds the entry regardless of header name casing", () => {
    expect(readCustomAuthorization('{"authorization": "Basic xyz"}')).toEqual({
      authorization: "Basic xyz",
      valid: true,
    });
  });

  it("answers valid with no authorization when headers hold none", () => {
    expect(readCustomAuthorization('{"X-Custom": "yes"}')).toEqual({
      authorization: null,
      valid: true,
    });
  });

  it("answers invalid for a torn header string", () => {
    expect(readCustomAuthorization("{")).toEqual({
      authorization: null,
      valid: false,
    });
  });

  it("answers invalid for JSON that is not a string record", () => {
    expect(readCustomAuthorization("[1, 2]")).toEqual({
      authorization: null,
      valid: false,
    });
  });
});

describe("authorizationForOrNull", () => {
  it("ignores an invalid stored headers string entirely", () => {
    expect(authorizationForOrNull("{", "bearer", "tok")).toBeNull();
  });

  it("prefers a custom header over the monitor's built-in token", () => {
    expect(
      authorizationForOrNull(
        '{"Authorization": "Bearer custom"}',
        "bearer",
        "built-in",
      ),
    ).toBe("Bearer custom");
  });

  it("falls back to the monitor's built-in bearer token", () => {
    expect(authorizationForOrNull(null, "bearer", "tok")).toBe("Bearer tok");
  });

  it("answers null when neither a custom header nor a bearer token exists", () => {
    expect(authorizationForOrNull(null, "bearer", null)).toBeNull();
  });

  it("answers null without the bearer auth method", () => {
    expect(authorizationForOrNull(null, "none", "tok")).toBeNull();
  });
});
