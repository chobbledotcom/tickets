import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { getSmsMessageForm, getSmsTargetForm } from "#shared/forms/sms.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["sms", "validation"]);

describe("SMS compose forms", () => {
  it("validates positive target listing and attendee ids", () => {
    const form = getSmsTargetForm();
    const check = (data: Record<string, string>) =>
      form.validate(new FormParams(data));
    for (const bad of [
      { attendee: "1", listing: "1x" },
      { attendee: "0", listing: "1" },
      { attendee: "1" },
      { listing: "1" },
    ]) {
      expect(check(bad)).toEqual({
        error: en["sms.error.invalid_target"],
        valid: false,
      });
    }
    expect(check({ attendee: "2", listing: "1" })).toEqual({
      valid: true,
      values: { attendee: 2, listing: 1 },
    });
  });

  it("validates message presence and character cap", () => {
    const form = getSmsMessageForm();
    const check = (message: string) =>
      form.validate(new FormParams({ message }));
    expect(check("   ")).toEqual({
      error: en["sms.error.message_empty"],
      valid: false,
    });
    const maxMsg = "x".repeat(SMS_MESSAGE_MAX_LENGTH);
    expect(check(`${maxMsg}x`)).toEqual({
      error: `Message must be ${SMS_MESSAGE_MAX_LENGTH} characters or fewer`,
      valid: false,
    });
    expect(check(maxMsg)).toEqual({
      valid: true,
      values: { message: maxMsg },
    });
  });
});
