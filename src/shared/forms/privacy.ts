// effects: pure
/**
 * Declarative form schemas for the owner Privacy page routes: orphan cleanup,
 * GDPR contact erasure, and provider refund case resolution.
 */

import type { ContactChannel } from "#db/contact-preferences.ts";
import type { ProviderRefundOwnerChoice } from "#db/provider-refund-case-resolution.ts";
import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import {
  type ChoiceOptions,
  type Field,
  hiddenField,
  requiredTextField,
} from "#shared/forms/field.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

const valueOption = <const TValue extends string>(value: TValue) => ({
  label: value,
  value,
});

const strictSelect = <const TName extends string, const TValue extends string>(
  name: TName,
  options: ChoiceOptions<TValue>,
  errorMessage: string,
) =>
  ({
    invalidMessage: errorMessage,
    label: name,
    name,
    options,
    required: true,
    requiredMessage: errorMessage,
    type: "select",
  }) as const;

const [FIRST_RETENTION, ...REST_RETENTIONS] = ORPHAN_RETENTION_OPTIONS;
const RETENTION_OPTIONS: ChoiceOptions = [
  valueOption(FIRST_RETENTION.value),
  ...REST_RETENTIONS.map(({ value }) => valueOption(value)),
];
const AUTO_PURGE_FIELD = "autoPurge";

const getPrivacyOrphansFields = () =>
  [
    strictSelect(
      "retention",
      RETENTION_OPTIONS,
      t("privacy.orphans.error_retention"),
    ),
    {
      checkedValue: "1",
      label: AUTO_PURGE_FIELD,
      name: AUTO_PURGE_FIELD,
      type: "checkbox",
    },
    hiddenField("action"),
  ] as const satisfies readonly Field[];

/** Orphaned-attendee retention and auto-purge form. */
export const getPrivacyOrphansForm = defineFieldsForm(getPrivacyOrphansFields);

const CONTACT_CHANNEL_OPTIONS: ChoiceOptions<ContactChannel> = [
  valueOption("email"),
  valueOption("sms"),
];

const getPrivacyEraseFields = () =>
  [
    requiredTextField(
      "identifier",
      t("privacy.erase.identifier_label"),
      t("privacy.erase.error_identifier"),
    ),
    strictSelect(
      "contactType",
      CONTACT_CHANNEL_OPTIONS,
      t("privacy.erase.error_type"),
    ),
  ] as const satisfies readonly Field[];

/** GDPR contact erasure form: identifier plus channel choice. */
export const getPrivacyEraseForm = defineFieldsForm(getPrivacyEraseFields);

const REFUND_CASE_CHOICE_OPTIONS: ChoiceOptions<
  "check_again" | ProviderRefundOwnerChoice
> = [
  valueOption("check_again"),
  valueOption("money_recorded"),
  valueOption("provider_confirmed_not_sent"),
  valueOption("provider_confirmed_returned"),
];

const getPrivacyRefundCaseFields = () => {
  const choiceError = t("privacy.refunds.error_choice");
  return [
    hiddenField("revision", {
      invalidMessage: choiceError,
      parse: parsePositiveInt,
      required: true as const,
      requiredMessage: choiceError,
    }),
    strictSelect("choice", REFUND_CASE_CHOICE_OPTIONS, choiceError),
  ] as const satisfies readonly Field[];
};

/** Provider refund case resolution form: revision plus owner action choice. */
export const getPrivacyRefundCaseForm = defineFieldsForm(
  getPrivacyRefundCaseFields,
);
