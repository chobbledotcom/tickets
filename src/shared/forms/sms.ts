// effects: pure
/**
 * Declarative form schema for the admin SMS compose route (`POST /admin/sms`).
 */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { type Field, hiddenField } from "#shared/forms/field.ts";
import { SMS_MESSAGE_MAX_LENGTH } from "#shared/sms/message-limit.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

const targetIdField = <const TName extends string>(name: TName) => {
  const message = t("sms.error.invalid_target");
  return hiddenField(name, {
    invalidMessage: message,
    parse: parsePositiveInt,
    required: true as const,
    requiredMessage: message,
  });
};

const getSmsComposeFields = () =>
  [
    targetIdField("listing"),
    targetIdField("attendee"),
    {
      label: t("sms.contact.message_label"),
      maxlength: SMS_MESSAGE_MAX_LENGTH,
      name: "message",
      required: true,
      requiredMessage: t("sms.error.message_empty"),
      type: "textarea",
    },
  ] as const satisfies readonly Field[];

/** Admin SMS compose form: target ids plus message body. */
export const getSmsComposeForm = defineFieldsForm(getSmsComposeFields);
