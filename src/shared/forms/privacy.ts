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
  type Field,
  hiddenField,
  requiredPositiveIntField,
  requiredTextField,
  valueOptions,
} from "#shared/forms/field.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";

const strictSelect = <const TName extends string, const TValue extends string>(
  name: TName,
  values: readonly [TValue, ...TValue[]],
  errorMessage: string,
) =>
  ({
    invalidMessage: errorMessage,
    label: name,
    name,
    options: valueOptions(values),
    required: true,
    requiredMessage: errorMessage,
    type: "select",
  }) as const;

const [FIRST_RETENTION, ...REST_RETENTIONS] = ORPHAN_RETENTION_OPTIONS;

/** Orphaned-attendee retention and auto-purge form. */
export const getPrivacyOrphansForm = defineFieldsForm(
  () =>
    [
      strictSelect(
        "retention",
        [FIRST_RETENTION.value, ...REST_RETENTIONS.map(({ value }) => value)],
        t("privacy.orphans.error_retention"),
      ),
      { label: "autoPurge", name: "autoPurge", type: "checkbox" },
      hiddenField("action"),
    ] as const satisfies readonly Field[],
);

export const CONTACT_CHANNEL_LABELS = {
  email: "privacy.erase.type_email",
  sms: "privacy.erase.type_phone",
} as const satisfies Record<ContactChannel, string>;

export const OWNER_CHOICE_LOG = {
  money_recorded: "privacy.refunds.log_money_recorded",
  provider_confirmed_not_sent: "privacy.refunds.log_not_sent",
  provider_confirmed_returned: "privacy.refunds.log_returned",
} as const satisfies Record<ProviderRefundOwnerChoice, string>;

/** GDPR contact erasure form: identifier plus channel choice. */
export const getPrivacyEraseForm = defineFieldsForm(
  () =>
    [
      requiredTextField(
        "identifier",
        t("privacy.erase.identifier_label"),
        t("privacy.erase.error_identifier"),
      ),
      strictSelect(
        "contactType",
        Object.keys(CONTACT_CHANNEL_LABELS) as [
          ContactChannel,
          ...ContactChannel[],
        ],
        t("privacy.erase.error_type"),
      ),
    ] as const satisfies readonly Field[],
);

/** Provider refund case resolution form: revision plus owner action choice. */
export const getPrivacyRefundCaseForm = defineFieldsForm(() => {
  const choiceError = t("privacy.refunds.error_choice");
  return [
    requiredPositiveIntField("revision", choiceError),
    strictSelect(
      "choice",
      [
        "check_again",
        ...(Object.keys(OWNER_CHOICE_LOG) as ProviderRefundOwnerChoice[]),
      ],
      choiceError,
    ),
  ] as const satisfies readonly Field[];
});
