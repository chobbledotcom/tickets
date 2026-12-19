// effects: pure
/**
 * Declarative form schemas for the admin SMS compose route (`POST /admin/sms`).
 */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { type Field, requiredPositiveIntField } from "#shared/forms/field.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";

/** Admin SMS target form: listing and attendee ids checked before lookup. */
export const getSmsTargetForm = defineFieldsForm(() => {
  const message = t("sms.error.invalid_target");
  return [
    { ...requiredPositiveIntField("listing", message), id: "sms-listing" },
    { ...requiredPositiveIntField("attendee", message), id: "sms-attendee" },
  ] as const satisfies readonly Field[];
});

/** Admin SMS body form: checked once the recipient and gateway are ready. */
export const getSmsMessageForm = defineFieldsForm(
  () =>
    [
      {
        id: "sms-message",
        label: t("sms.contact.message_label"),
        maxlength: SMS_MESSAGE_MAX_LENGTH,
        name: "message",
        required: true,
        requiredMessage: t("sms.error.message_empty"),
        rows: 4,
        type: "textarea",
      },
    ] as const satisfies readonly Field[],
);
