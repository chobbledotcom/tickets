import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getRethrowErrors,
  getSkipLoginDelay,
  setRethrowErrors,
  setSkipLoginDelay,
} from "#shared/test-overrides.ts";

describe("test-overrides", () => {
  describe("getRethrowErrors", () => {
    it("returns null from initializer after reset", () => {
      setRethrowErrors(null);
      expect(getRethrowErrors()).toBeNull();
    });
  });

  describe("getSkipLoginDelay", () => {
    it("returns false from initializer after reset", () => {
      setSkipLoginDelay(false);
      expect(getSkipLoginDelay()).toBe(false);
    });

    it("returns false from env-based initializer when TEST_SKIP_LOGIN_DELAY is not set", () => {
      setSkipLoginDelay(null);
      expect(getSkipLoginDelay()).toBe(false);
    });
  });
});
