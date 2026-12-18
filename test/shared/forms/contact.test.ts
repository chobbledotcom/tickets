/** Direct tests for forms/contact.ts — the public contact and admin support forms. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import { getContactForm, getSupportForm } from "#shared/forms/contact.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const invalidEmailMessage = "Please enter a valid email address.";

describe("getContactForm", () => {
  it("declares required email and message fields with caps", () => {
    const [email, message] = getContactForm().fields;
    expect(email.autocomplete).toBe("email");
    expect(email.maxlength).toBe(MAX_INPUT_LENGTH);
    expect(email.name).toBe("email");
    expect(email.required).toBe(true);
    expect(email.type).toBe("email");
    expect(message.maxlength).toBe(MAX_TEXTAREA_LENGTH);
    expect(message.name).toBe("message");
    expect(message.required).toBe(true);
    expect(message.type).toBe("textarea");
  });

  it("renders the catalogued labels onto email and message controls", async () => {
    // A per-request saved-form slot: another suite's contact POST cannot
    // leave an "email" value behind, so the echo would appear here if the
    // slot leaked across requests.
    expect(await withRequestContext(() => getContactForm().render())).toBe(
      `<label>Your email address<span aria-hidden="true" class="field-requirement">*</span><span class="visually-hidden">Required</span><input autocomplete="email" maxlength="${MAX_INPUT_LENGTH}" name="email" required type="email"></label>` +
        `<label>Message<span aria-hidden="true" class="field-requirement">*</span><span class="visually-hidden">Required</span><textarea maxlength="${MAX_TEXTAREA_LENGTH}" name="message" required></textarea></label>`,
    );
  });

  it("rejects a missing or malformed email with the invalid-email message", () => {
    for (const value of ["", "not-an-email", "user@example", "a@b"]) {
      expect(
        getContactForm().validate(
          new FormParams({ email: value, message: "Hello" }),
        ),
        value,
      ).toEqual({ error: invalidEmailMessage, valid: false });
    }
  });

  it("accepts a valid email and message, trimming and lowercasing the email", () => {
    expect(
      getContactForm().validate(
        new FormParams({ email: "  Buyer@EXAMPLE.test ", message: "  Hi  " }),
      ),
    ).toEqual({
      valid: true,
      values: { email: "buyer@example.test", message: "Hi" },
    });
  });

  it("rejects an email past the 250-character cap", () => {
    const localPart = "a".repeat(MAX_INPUT_LENGTH - "@example.test".length + 1);
    const result = getContactForm().validate(
      new FormParams({ email: `${localPart}@example.test`, message: "Hi" }),
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).toBe(
        "Your email address must be 250 characters or fewer",
      );
    }
  });
});

describe("getSupportForm", () => {
  it("rejects a blank message and enforces the textarea ceiling", () => {
    expect(
      getSupportForm().validate(new FormParams({ message: "   " })),
    ).toEqual({ error: "Please enter a message.", valid: false });
    expect(
      getSupportForm().validate(
        new FormParams({ message: "a".repeat(MAX_TEXTAREA_LENGTH) }),
      ).valid,
    ).toBe(true);
    expect(
      getSupportForm().validate(
        new FormParams({ message: "a".repeat(MAX_TEXTAREA_LENGTH + 1) }),
      ),
    ).toEqual({
      error: `Message must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      valid: false,
    });
  });
});
