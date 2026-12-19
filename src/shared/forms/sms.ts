// effects: pure
/**
 * Declarative form schemas for the admin SMS compose route (`POST /admin/sms`).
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

const getSmsTargetFields = () =>
  [
    targetIdField("listing"),
    targetIdField("attendee"),
  ] as const satisfies readonly Field[];

/** Admin SMS compose target ids (validated before loading the attendee). */
export const getSmsTargetForm = defineFieldsForm(getSmsTargetFields);

const getSmsMessageFields = () =>
  [
    {
      label: t("sms.contact.message_label"),
      maxlength: SMS_MESSAGE_MAX_LENGTH,
      name: "message",
      required: true,
      requiredMessage: t("sms.error.message_empty"),
      type: "textarea",
    },
  ] as const satisfies readonly Field[];

/** Admin SMS compose message body (validated once target and gateway exist). */
export const getSmsMessageForm = defineFieldsForm(getSmsMessageFields);
