import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getContactForm, getSupportForm } from "#shared/forms/contact.ts";
import { FormParams } from "#shared/forms/data.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const email = "buyer@example.test";
const atLimit = "a".repeat(MAX_TEXTAREA_LENGTH);

describe("Contact", () => {
  it("renders a required email field with autocomplete and the cap", async () => {
    const html = await withRequestContext(() => getContactForm().render());
    expect(html).toContain(
      `<label>Your email address<span aria-hidden="true" class="field-requirement">*</span><span class="visually-hidden">Required</span><input autocomplete="email" maxlength="${MAX_INPUT_LENGTH}" name="email" required type="email"></label>`,
    );
  });

  it("refuses a missing or invalid email before it checks the message", () => {
    for (const fields of [
      {},
      { email: "not-an-email" },
      { email: "user@example" },
      { email: "a@b", message: `${atLimit}x` },
    ]) {
      expect(getContactForm().validate(new FormParams(fields))).toEqual({
        error: "Please enter a valid email address.",
        valid: false,
      });
    }
  });

  it("normalises the email and preserves line breaks in the message", () => {
    const form = new FormParams({
      email: "  Buyer@EXAMPLE.test ",
      message: "  Hello\nthere!  ",
    });
    expect(getContactForm().validate(form)).toEqual({
      valid: true,
      values: { email, message: "Hello\nthere!" },
    });
  });

  it("rejects an email past the 250-character cap", () => {
    const localPart = "a".repeat(MAX_INPUT_LENGTH - "@example.test".length + 1);
    const form = new FormParams({ email: `${localPart}@example.test` });
    expect(getContactForm().validate(form)).toEqual({
      error: "Your email address must be 250 characters or fewer",
      valid: false,
    });
  });
});

for (const [name, getForm, accepted] of [
  ["Contact", getContactForm, { email }],
  ["Support", getSupportForm, {}],
] as const) {
  describe(`${name} message`, () => {
    it("renders a required message box with the server limit", async () => {
      const html = await withRequestContext(() => getForm().render());
      expect(html).toContain(
        `<textarea maxlength="${MAX_TEXTAREA_LENGTH}" name="message" required></textarea>`,
      );
    });

    it("refuses a missing or blank message", () => {
      for (const form of [{ email }, { email, message: " \t\n" }]) {
        expect(getForm().validate(new FormParams(form))).toEqual({
          error: "Please enter a message.",
          valid: false,
        });
      }
    });

    it("accepts the limit after trim and returns only the offered fields", () => {
      const form = new FormParams({ email, message: ` ${atLimit} ` });
      expect(getForm().validate(form)).toEqual({
        valid: true,
        values: { ...accepted, message: atLimit },
      });
    });

    it("refuses one extra character", () => {
      const form = new FormParams({ email, message: `${atLimit}x` });
      expect(getForm().validate(form)).toEqual({
        error: `Message must be ${MAX_TEXTAREA_LENGTH} characters or fewer.`,
        valid: false,
      });
    });
  });
}
