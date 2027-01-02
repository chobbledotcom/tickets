import { mapValues } from "@std/collections/map-values";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getPrivacyOrphansForm,
  getPrivacyRefundCaseForm,
} from "#features/privacy/forms.ts";
import { FormParams } from "#shared/forms/data.ts";
import { REFUND_OWNER_CHOICES } from "#shared/provider-refunds/choices.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["privacy", "validation"]);

const check = <T>(
  form: { validate: (params: FormParams) => T },
  data: Record<string, string>,
): T => form.validate(new FormParams(data));

describe("privacy forms", () => {
  it("validates orphan retention choice and autoPurge checkbox presence", () => {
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
    expect(check(form, { retention: "0" })).toEqual({
      valid: true,
      values: { action: "", autoPurge: false, retention: "0" },
    });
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

  it("gives each refund choice its catalog label", () => {
    const [, choice] = getPrivacyRefundCaseForm().fields;
    expect(choice.options).toEqual([
      { label: en["privacy.refunds.check_again"], value: "check_again" },
      ...Object.values(
        mapValues(REFUND_OWNER_CHOICES, ({ label }, value) => ({
          label: en[label],
          value,
        })),
      ),
    ]);
  });
});
