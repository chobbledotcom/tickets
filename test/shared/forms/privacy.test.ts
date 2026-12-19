import { mapValues } from "@std/collections/map-values";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FormParams } from "#shared/form-data.ts";
import {
  getPrivacyEraseForm,
  getPrivacyOrphansForm,
  getPrivacyRefundCaseForm,
  REFUND_OWNER_CHOICES,
} from "#shared/forms/privacy.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["privacy", "validation"]);

const check = <T>(
  form: { validate: (p: FormParams) => T },
  data: Record<string, string>,
): T => form.validate(new FormParams(data));

describe("privacy forms", () => {
  it("validates orphan retention choice and autoPurge checkbox value", () => {
    const form = getPrivacyOrphansForm();
    for (const bad of [{ retention: "abc" }, {}]) {
      expect(check(form, bad)).toEqual({
        error: en["privacy.orphans.error_retention"],
        valid: false,
      });
    }
    expect(
      check(form, { action: "purge", autoPurge: "true", retention: "365" }),
    ).toEqual({
      valid: true,
      values: { action: "purge", autoPurge: true, retention: "365" },
    });
    expect(check(form, { autoPurge: "1", retention: "0" })).toEqual({
      valid: true,
      values: { action: "", autoPurge: true, retention: "0" },
    });
    for (const autoPurge of ["0", "on", " 1 ", " true "]) {
      expect(check(form, { autoPurge, retention: "0" })).toEqual({
        valid: true,
        values: { action: "", autoPurge: false, retention: "0" },
      });
    }
  });

  it("validates erase identifier before contact channel", () => {
    const form = getPrivacyEraseForm();
    const cases: readonly [Record<string, string>, unknown][] = [
      [
        { contactType: "fax", identifier: "   " },
        { error: en["privacy.erase.error_identifier"], valid: false },
      ],
      [
        { contactType: "fax", identifier: "123" },
        { error: en["privacy.erase.error_type"], valid: false },
      ],
      [
        { identifier: "123" },
        { error: en["privacy.erase.error_type"], valid: false },
      ],
      [
        { contactType: "email", identifier: "a@b.test" },
        {
          valid: true,
          values: { contactType: "email", identifier: "a@b.test" },
        },
      ],
      [
        { contactType: "sms", identifier: "+441" },
        { valid: true, values: { contactType: "sms", identifier: "+441" } },
      ],
      [
        { contactType: "email", identifier: "x".repeat(MAX_INPUT_LENGTH + 1) },
        {
          error: `${en["privacy.erase.identifier_label"]} must be ${MAX_INPUT_LENGTH} characters or fewer`,
          valid: false,
        },
      ],
    ];
    for (const [input, expected] of cases) {
      expect(check(form, input)).toEqual(expected);
    }
  });

  it("validates provider refund case revision and owner choices", () => {
    const form = getPrivacyRefundCaseForm();
    for (const bad of [
      {},
      { choice: "check_again" },
      { choice: "check_again", revision: "0" },
      { choice: "check_again", revision: "1x" },
      { choice: "unknown", revision: "1" },
      { revision: "1" },
    ]) {
      expect(check(form, bad)).toEqual({
        error: en["privacy.refunds.error_choice"],
        valid: false,
      });
    }
    for (const choice of [
      "check_again",
      "money_recorded",
      "provider_confirmed_not_sent",
      "provider_confirmed_returned",
    ] as const) {
      expect(check(form, { choice, revision: "2" })).toEqual({
        valid: true,
        values: { choice, revision: 2 },
      });
    }
  });

  it("offers email first and gives each refund answer its own log text", () => {
    const [, contactType] = getPrivacyEraseForm().fields;
    expect(contactType.options).toEqual([
      { label: en["privacy.erase.type_email"], value: "email" },
      { label: en["privacy.erase.type_phone"], value: "sms" },
    ]);
    expect(mapValues(REFUND_OWNER_CHOICES, ({ log }) => log)).toEqual({
      money_recorded: "privacy.refunds.log_money_recorded",
      provider_confirmed_not_sent: "privacy.refunds.log_not_sent",
      provider_confirmed_returned: "privacy.refunds.log_returned",
    });
  });
});
