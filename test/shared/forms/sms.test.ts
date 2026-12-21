import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { getSmsMessageForm, getSmsTargetForm } from "#shared/forms/sms.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["sms", "validation"]);

describe("SMS forms", () => {
  it("validates positive target ids", () => {
    const checkTarget = (data: Record<string, string>) =>
      getSmsTargetForm().validate(new FormParams(data));

    for (const bad of [
      { attendee: "1", listing: "1x" },
      { attendee: "0", listing: "1" },
      { attendee: "1" },
      { listing: "1" },
    ]) {
      expect(checkTarget(bad)).toEqual({
        error: en["sms.error.invalid_target"],
        valid: false,
      });
    }
    expect(checkTarget({ attendee: "2", listing: "1" })).toEqual({
      valid: true,
      values: { attendee: 2, listing: 1 },
    });
  });

  it("validates message presence and length cap", () => {
    const checkMessage = (data: Record<string, string>) =>
      getSmsMessageForm().validate(new FormParams(data));

    expect(checkMessage({ message: "   " })).toEqual({
      error: en["sms.error.message_empty"],
      valid: false,
    });
    const maxMsg = "x".repeat(SMS_MESSAGE_MAX_LENGTH);
    expect(checkMessage({ message: `${maxMsg}x` })).toEqual({
      error: `Message must be ${SMS_MESSAGE_MAX_LENGTH} characters or fewer`,
      valid: false,
    });
    expect(checkMessage({ message: maxMsg })).toEqual({
      valid: true,
      values: { message: maxMsg },
    });
  });
});
