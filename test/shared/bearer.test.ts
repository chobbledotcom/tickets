import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bearerAuthorization, bearerTokenOrNull } from "#shared/bearer.ts";

describe("bearer authorization", () => {
  it("builds a bearer authorization value", () => {
    expect(bearerAuthorization("site-key")).toBe("Bearer site-key");
  });

  for (const authorization of ["Bearer site-key", "bearer site-key"]) {
    it(`reads ${authorization}`, () => {
      expect(bearerTokenOrNull(authorization)).toBe("site-key");
    });
  }

  for (const authorization of [null, "", "Basic site-key", "Bearer two keys"]) {
    it(`rejects ${String(authorization)}`, () => {
      expect(bearerTokenOrNull(authorization)).toBeNull();
    });
  }
});
