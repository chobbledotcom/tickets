// effects: pure
import { t } from "#i18n";
import { ContactChannelSchema } from "#shared/contact-channel.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { picklistOptions } from "#templates/fields/picklist-options.ts";

export const PRIVACY_ERASE_FORM_ID = "privacy-erase";

const channelLabels = {
  email: "privacy.erase.type_email",
  sms: "privacy.erase.type_phone",
} as const;

export const getPrivacyEraseForm = defineFieldsForm(() => {
  const chooseChannel = t("privacy.erase.error_type");
  return [
    {
      hint: t("privacy.erase.identifier_hint"),
      label: t("privacy.erase.identifier_label"),
      lookup: true,
      name: "identifier",
      required: true,
      requiredMessage: t("privacy.erase.error_identifier"),
      type: "text",
    },
    {
      invalidMessage: chooseChannel,
      label: t("privacy.erase.type_label"),
      name: "contactType",
      options: picklistOptions(ContactChannelSchema, (channel) =>
        t(channelLabels[channel]),
      ),
      required: true,
      requiredMessage: chooseChannel,
      type: "select",
    },
  ] as const;
});
