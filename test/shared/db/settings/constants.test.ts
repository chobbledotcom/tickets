/** Direct tests for db/settings/constants.ts — the email-template cap and
 *  the Stripe secret-prefix classifier. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  keyModeOf,
  MAX_EMAIL_TEMPLATE_LENGTH,
} from "#db/settings/constants.ts";
import { expectConstantValue } from "#test-utils/assertions/constant.ts";

describe("MAX_EMAIL_TEMPLATE_LENGTH", () => {
  it("allows a 50 KB template body", () => {
    expectConstantValue(
      "MAX_EMAIL_TEMPLATE_LENGTH",
      MAX_EMAIL_TEMPLATE_LENGTH,
      51_200,
    );
  });
});

describe("keyModeOf", () => {
  it("classifies a Stripe test secret", () => {
    expect(keyModeOf("sk_test_51JsZxk")).toBe("test");
  });

  it("classifies a Stripe live secret", () => {
    expect(keyModeOf("sk_live_51JsZxk")).toBe("live");
  });

  it("returns null for a SumUp key, whose account names its mode", () => {
    expect(keyModeOf("sup_sk_MvxmLOl0")).toBeNull();
  });

  it("returns null for a key without a known prefix", () => {
    expect(keyModeOf("pk_live_51JsZxk")).toBeNull();
  });

  it("returns null for an empty key", () => {
    expect(keyModeOf("")).toBeNull();
  });

  it("requires the whole prefix, not just its letters", () => {
    expect(keyModeOf("sk_testimonial_x")).toBeNull();
    expect(keyModeOf("sk_livestream_x")).toBeNull();
  });
});
