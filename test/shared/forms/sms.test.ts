import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { getSmsComposeForm } from "#shared/forms/sms.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["sms", "validation"]);

describe("getSmsComposeForm", () => {
  const check = (data: Record<string, string>) =>
    getSmsComposeForm().validate(new FormParams(data));

  it("validates positive target ids, message presence, and message cap", () => {
    for (const bad of [
      { attendee: "1", listing: "1x", message: "Hi" },
      { attendee: "0", listing: "1", message: "Hi" },
      { attendee: "1", message: "Hi" },
      { listing: "1", message: "Hi" },
    ]) {
      expect(check(bad)).toEqual({
        error: en["sms.error.invalid_target"],
        valid: false,
      });
    }
    expect(check({ attendee: "2", listing: "1", message: "   " })).toEqual({
      error: en["sms.error.message_empty"],
      valid: false,
    });
    const maxMsg = "x".repeat(SMS_MESSAGE_MAX_LENGTH);
    expect(
      check({ attendee: "2", listing: "1", message: `${maxMsg}x` }),
    ).toEqual({
      error: `Message must be ${SMS_MESSAGE_MAX_LENGTH} characters or fewer`,
      valid: false,
    });
    expect(check({ attendee: "2", listing: "1", message: maxMsg })).toEqual({
      valid: true,
      values: { attendee: 2, listing: 1, message: maxMsg },
    });
  });
});
