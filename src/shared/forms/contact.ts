// effects: pure
import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { tooLongErrorOrNull } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { parseEmail } from "#shared/validation/email.ts";

const contactEmailField = () => {
  const invalidEmail = `${t("fields.validation.email")}.`;
  return {
    autocomplete: "email",
    invalidMessage: invalidEmail,
    label: t("public.contact_email_label"),
    maxlength: MAX_INPUT_LENGTH,
    name: "email",
    parse: parseEmail,
    required: true,
    requiredMessage: invalidEmail,
    type: "email",
  } as const;
};

const messageField = () => {
  const label = t("common.message");
  return {
    label,
    maxlength: MAX_TEXTAREA_LENGTH,
    name: "message",
    required: true,
    requiredMessage: t("public.message_required"),
    type: "textarea",
    // Check the cap after the email and keep the full stop in the flash.
    validate: (text: string) => {
      const error = tooLongErrorOrNull([
        { label, max: MAX_TEXTAREA_LENGTH, text },
      ]);
      return error === null ? null : `${error}.`;
    },
  } as const;
};

export const getSupportForm = defineFieldsForm(() => [messageField()] as const);

export const getContactForm = defineFieldsForm(
  () => [contactEmailField(), messageField()] as const,
);
