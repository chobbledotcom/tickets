// effects: pure
/** Site builder form fields. */

import { t } from "#i18n";
import { defineForm } from "#shared/forms/definition.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  builtSiteBox,
  denoDeployOption,
  providerChoices,
} from "#templates/fields/admin.ts";

export const builderForm = defineForm({
  fields: [
    {
      ...builtSiteBox("siteName", "name", "text" as const),
      maxlength: MAX_INPUT_LENGTH,
      minlength: 1,
      required: true,
    },
    ...providerChoices({
      db: [
        {
          label: t("fields.built_site.provider.bunny_db_auto"),
          value: "bunny",
        },
        { label: t("fields.built_site.provider.turso_auto"), value: "turso" },
        { label: t("fields.built_site.provider.manual_db"), value: "manual" },
      ],
      hosting: [
        { label: t("fields.built_site.provider.bunny_edge"), value: "bunny" },
        denoDeployOption(),
      ],
    }),
    {
      ...builtSiteBox("dbUrl", "db_url", "url" as const),
      hint: t("fields.built_site.auto_provision_hint"),
    },
    {
      ...builtSiteBox("dbToken", "db_token", "password" as const),
      hint: t("fields.built_site.auto_provision_hint"),
      // A libsql auth token is a pasted machine credential, like the wallet
      // PEM keys: a real one runs past the single-line cap.
      maxlength: MAX_TEXTAREA_LENGTH,
    },
  ] as const,
});
