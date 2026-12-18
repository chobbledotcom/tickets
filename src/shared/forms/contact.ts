// effects: pure
import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { parseEmail } from "#shared/validation/email.ts";

const invalidEmail = "Please enter a valid email address.";

const contactEmailField = () =>
  ({
    autocomplete: "email",
    invalidMessage: invalidEmail,
    label: t("public.contact_email_label"),
    maxlength: MAX_INPUT_LENGTH,
    name: "email",
    parse: parseEmail,
    required: true,
    requiredMessage: invalidEmail,
    type: "email",
  }) as const;

const messageField = () =>
  ({
    label: t("common.message"),
    maxlength: MAX_TEXTAREA_LENGTH,
    name: "message",
    required: true,
    requiredMessage: "Please enter a message.",
    type: "textarea",
  }) as const;

/** The admin support form: just the message box. */
export const getSupportForm = defineFieldsForm(() => [messageField()] as const);

/** The public contact form: email address plus message box. Built per call so
 *  its labels read the catalog inside the requesting page's message groups. */
export const getContactForm = defineFieldsForm(
  () => [contactEmailField(), messageField()] as const,
);
