import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import {
  getSmsComposeForm,
  smsComposeErrorRedirect,
} from "#shared/forms/sms.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["sms", "validation"]);

describe("SMS compose form", () => {
  it("validates target ids, message presence, and character cap", () => {
    const form = getSmsComposeForm();
    const check = (data: Record<string, string>) =>
      form.validate(new FormParams(data));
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

  it("targets the attendee compose page only when both ids are valid", () => {
    expect(
      smsComposeErrorRedirect(new FormParams({ attendee: "2", listing: "1" })),
    ).toBe("/admin/sms?listing=1&attendee=2");
    expect(
      smsComposeErrorRedirect(new FormParams({ attendee: "2", listing: "1x" })),
    ).toBe("/admin/sms");
    expect(smsComposeErrorRedirect(new FormParams({ listing: "1" }))).toBe(
      "/admin/sms",
    );
  });
});
