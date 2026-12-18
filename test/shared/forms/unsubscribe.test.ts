import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { getUnsubscribeForm } from "#shared/forms/unsubscribe.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["unsubscribe"]);

describe("getUnsubscribeForm", () => {
  it("requires the contact hash and reads an optional action", () => {
    const check = (data: Record<string, string>) =>
      getUnsubscribeForm().validate(new FormParams(data));
    expect(check({ action: "unsubscribe" })).toEqual({
      error: en["unsubscribe.invalid_link_flash"],
      valid: false,
    });
    expect(check({ action: "resubscribe", email: "hash1" })).toEqual({
      valid: true,
      values: { action: "resubscribe", email: "hash1" },
    });
    expect(check({ email: "hash1" })).toEqual({
      valid: true,
      values: { action: "", email: "hash1" },
    });
  });
});
