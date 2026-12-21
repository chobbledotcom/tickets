import * as v from "valibot";
import { getCacheState } from "#db/settings/cache-state.ts";
import { type SmsConnection, saveSmsConnection } from "#db/settings/groups.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import type {
  SettingsFormSaver,
  SettingsFormValues,
} from "#routes/admin/settings/form-handler.ts";
import { staleEditMessage } from "#shared/flash-context.ts";
import type { SecretFieldResult } from "#shared/forms/secret.ts";
import { normalizePath } from "#shared/path.ts";
import type { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import {
  reviewedSettings,
  reviewMatches,
  SETTING_GROUPS,
  type SettingsReview,
} from "#shared/settings/review.ts";
import {
  DEFAULT_SMS_BASE_URL,
  getSmsGatewayConfig,
} from "#shared/sms/gateway.ts";
import { safeSmsServerDraft } from "#shared/sms/server.ts";
import { isSafeServerFetchUrl } from "#shared/url-safety.ts";

const Server = v.pipe(
  v.string(),
  v.check(isSafeServerFetchUrl),
  v.check((address) => safeSmsServerDraft(address) === address),
);

// Basic auth uses a colon as the separator and btoa accepts only bytes.
const LoginText = v.pipe(v.string(), v.regex(/^[\x20-\x7e\xa0-\xff]+$/));
const PhoneLogin = v.object({
  password: v.optional(LoginText),
  username: v.pipe(
    LoginText,
    v.check((name) => !name.includes(":")),
  ),
});

const secretValue = (secret: SecretFieldResult): string | undefined => {
  if (secret.action === "provided") return secret.value;
  return secret.action === "cleared" ? "" : undefined;
};

const changed = () => ({
  error: staleEditMessage(t("error.settings_changed")),
  status: 409,
});

/** A mask belongs to the saved phone account, not to the rejected draft. */
const retainedSecretError = (
  connection: SmsConnection,
  maskedWebhook: boolean,
): string | null => {
  const saved = getSmsGatewayConfig();
  const sameAccount =
    saved !== null &&
    saved.username === connection.username &&
    saved.baseUrl === normalizePath(connection.baseUrl || DEFAULT_SMS_BASE_URL);
  if (
    !sameAccount &&
    (connection.password === undefined || connection.passphrase === undefined)
  ) {
    return t("sms.settings.replace_login");
  }
  const hasWebhook = settings.smsGateway.hasWebhookSecret;
  if (
    (maskedWebhook && !hasWebhook) ||
    (!sameAccount && hasWebhook && connection.webhookSecret === undefined)
  ) {
    return t("sms.settings.replace_webhook");
  }
  return null;
};

const saveConnection = async (
  review: SettingsReview,
  connection: SmsConnection,
  fields: { missingServer: boolean; maskedWebhook: boolean },
) => {
  const { missingServer, maskedWebhook } = fields;
  if (
    missingServer ||
    connection.password === undefined ||
    connection.passphrase === undefined ||
    connection.webhookSecret === undefined
  ) {
    await settings.loadKeys(SETTING_GROUPS.smsGateway);
    if (!reviewMatches("smsGateway", review, getCacheState())) return changed();
    if (missingServer && settings.smsGatewayBaseUrl) {
      return { error: t("sms.settings.missing_server"), status: 422 };
    }
    const error = retainedSecretError(connection, maskedWebhook);
    if (error) return { error, status: 422 };
  }
  return (await saveSmsConnection(review, connection)) ? null : changed();
};

export const smsGatewaySaver: SettingsFormSaver<
  SettingsFormValues<typeof SETTINGS_FORMS.smsGateway>
> = {
  save: async (values, form) => {
    const connection = {
      baseUrl: values.smsGatewayBaseUrl,
      passphrase: secretValue(values.smsGatewayPassphrase),
      password: secretValue(values.smsGatewayPassword),
      username: values.smsGatewayUsername,
      webhookSecret: form.has("smsGatewayWebhookSecret")
        ? secretValue(values.smsGatewayWebhookSecret)
        : undefined,
    };
    const disconnect =
      connection.username === "" &&
      Object.keys(values).every(
        (name) => form.get(name) === "" && form.getAll(name).length === 1,
      );
    if (
      !disconnect &&
      (!v.is(PhoneLogin, connection) || connection.passphrase === "")
    ) {
      return { error: t("sms.settings.invalid_login"), status: 422 };
    }
    return saveConnection(reviewedSettings(form), connection, {
      maskedWebhook: values.smsGatewayWebhookSecret.action === "unchanged",
      missingServer: !form.has("smsGatewayBaseUrl"),
    });
  },
  validate: ({ smsGatewayBaseUrl }) =>
    !smsGatewayBaseUrl || v.is(Server, smsGatewayBaseUrl)
      ? null
      : t("sms.settings.invalid_server"),
};
