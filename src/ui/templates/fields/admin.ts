// effects: pure
/**
 * Admin/operator form fields — login, setup, password change, payment-provider
 * keys, invite user, holidays, and built-site management. Each is a per-request
 * builder because every label/hint flows through the i18n layer.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import {
  defineFieldsForm,
  defineForm,
  type FormValues,
} from "#shared/forms/definition.ts";
import type { Field, InputField } from "#shared/forms/field.ts";
import {
  MAX_INPUT_LENGTH,
  MAX_TEXTAREA_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "#shared/limits.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import { HOLIDAY_FIELDS } from "#shared/records/holiday-fields.ts";
import { LOGISTICS_AGENT_FIELDS } from "#shared/records/logistics-agent-fields.ts";
import { firstOf } from "#shared/required-value.ts";
import { blankThenPicklistOptions } from "#templates/fields/picklist-options.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";
import {
  getUsernameFieldBase,
  validateHttpsDomainUrl,
  validateUpdateTier,
  validateUsername,
} from "#templates/fields/validators.ts";
import { AdminLevelSchema } from "#types";

/**
 * Login form field definitions (per-request builder)
 */
const getLoginFields = () =>
  [
    { ...getUsernameFieldBase(), autocomplete: "username" },
    {
      autocomplete: "current-password",
      label: t("fields.login.password"),
      name: "password",
      required: true,
      type: "password",
    },
  ] as const satisfies readonly Field[];

export const getLoginForm = defineFieldsForm(getLoginFields);

export const getHolidayForm = fieldsForm(HOLIDAY_FIELDS);

export const getLogisticsAgentForm = fieldsForm(LOGISTICS_AGENT_FIELDS);

/** One built-site box: its label and placeholder come from the field's
 * catalog keys, so every form naming this value says the same words. */
export const builtSiteBox = <Name extends string, Type extends string>(
  name: Name,
  key: string,
  type: Type,
): {
  label: string;
  name: Name;
  placeholder: string;
  type: Type;
} => ({
  label: t(`fields.built_site.${key}`),
  name,
  placeholder: t(`fields.built_site.${key}_placeholder`),
  type,
});

const builtSiteChoice = <
  Name extends string,
  const Options extends readonly { label: string; value: string }[],
>(
  name: Name,
  key: string,
  options: Options,
): { label: string; name: Name; options: Options; type: "select" } => ({
  label: t(`fields.built_site.${key}`),
  name,
  options,
  type: "select",
});

/** The one hosting option both provider lists share, word for word. Built on
 * demand, after the page's message group is loaded. */
export const denoDeployOption = (): { label: string; value: "deno" } => ({
  label: t("fields.built_site.provider.deno_deploy"),
  value: "deno",
});

/** The hosting and database provider choices, worded per form. */
export const providerChoices = <
  const Hosting extends readonly { label: string; value: string }[],
  const Db extends readonly { label: string; value: string }[],
>(choices: {
  db: Db;
  hosting: Hosting;
}): readonly [
  {
    label: string;
    name: "hostingProvider";
    options: Hosting;
    type: "select";
  },
  { label: string; name: "dbProvider"; options: Db; type: "select" },
] => [
  builtSiteChoice("hostingProvider", "hosting_provider", choices.hosting),
  builtSiteChoice("dbProvider", "db_provider", choices.db),
];

/**
 * Built site form field definitions (per-request builder)
 */
/** The "(visit)" link that follows the Site URL label: it opens the address a
 *  visitor reaches, which the saved URL names. */
const visitLinkHtml = (visitUrl: string): string =>
  ` <a href="${escapeHtml(visitUrl)}" target="_blank" rel="noopener noreferrer">${t("fields.built_site.visit_site")}</a>`;

const getBuiltSiteFields = (visitUrl?: string) =>
  [
    { ...builtSiteBox("name", "name", "text" as const), required: true },
    {
      ...builtSiteBox("siteUrl", "site_url", "url" as const),
      required: true,
      validate: validateHttpsDomainUrl,
      ...(visitUrl && { labelSuffixHtml: visitLinkHtml(visitUrl) }),
    },
    builtSiteBox("dbUrl", "db_url", "url" as const),
    {
      ...builtSiteBox("dbToken", "db_token", "password" as const),
      // A libsql auth token is a pasted machine credential, like the wallet
      // PEM keys: a real one runs past the single-line cap.
      maxlength: MAX_TEXTAREA_LENGTH,
    },
    builtSiteBox("hostingId", "hosting_id", "text" as const),
    /* jscpd:ignore-start -- static provider choice options matching builder.ts */
    ...providerChoices({
      db: [
        { label: t("fields.built_site.provider.bunny_db"), value: "bunny" },
        { label: t("fields.built_site.provider.turso"), value: "turso" },
      ],
      hosting: [
        {
          label: t("fields.built_site.provider.bunny_hosting"),
          value: "bunny",
        },
        denoDeployOption(),
      ],
    }),
    /* jscpd:ignore-end */
    {
      hint: t("fields.built_site.assignable_hint"),
      label: t("fields.built_site.assignable"),
      name: "assignable",
      options: [{ label: t("fields.built_site.assignable_label"), value: "1" }],
      type: "checkbox-group",
    },
    {
      hint: t("fields.built_site.updates_hint"),
      label: t("fields.built_site.updates"),
      name: "updates",
      // Ordered safest-first so release heads the dropdown (the create form
      // pre-selects it and the table layer defaults to it). Omit `defaultValue`:
      // with it, validation fills an omitted field with the default and silently
      // overwrites an existing channel on edit. The route carries only a
      // recognised value so an absent field preserves the stored channel.
      options: [
        { label: t("fields.built_site.updates_release"), value: "release" },
        { label: t("fields.built_site.updates_beta"), value: "beta" },
        { label: t("fields.built_site.updates_alpha"), value: "alpha" },
      ],
      type: "select",
      validate: validateUpdateTier,
    },
  ] as const satisfies readonly Field[];

export const getBuiltSiteForm = defineFieldsForm(getBuiltSiteFields);

/** Password field telling the browser to offer a new password, not a saved one.
 *  The length cap applies only to a new credential chosen here. Login and
 *  current-password fields must accept any length an older site allowed. */
const newPasswordField = <TName extends string>(
  name: TName,
  label: string,
  { confirm }: { confirm?: boolean } = {},
): InputField<TName> & { required: true } => ({
  autocomplete: "new-password",
  label,
  maxlength: MAX_INPUT_LENGTH,
  name,
  required: true,
  type: "password",
  ...(!confirm && {
    hint: t("fields.setup.password_hint"),
    minlength: PASSWORD_MIN_LENGTH,
  }),
});

const newPasswordFields = <TName extends string, TConfirmName extends string>(
  name: TName,
  label: string,
  confirmName: TConfirmName,
  confirmLabel: string,
) =>
  [
    newPasswordField(name, label),
    newPasswordField(confirmName, confirmLabel, { confirm: true }),
  ] as const;

/**
 * Setup form field definitions (per-request builder)
 * Note: Stripe keys are now configured via environment variables
 */
const getSetupFields = () =>
  [
    {
      autocomplete: "username",
      hint: t("fields.setup.username_hint"),
      label: t("fields.setup.username"),
      maxlength: MAX_INPUT_LENGTH,
      minlength: 1,
      name: "adminUsername",
      pattern: "[a-zA-Z0-9][a-zA-Z0-9_\\-]*",
      required: true,
      title: t("fields.setup.username_title"),
      type: "text",
      validate: validateUsername,
    },
    ...newPasswordFields(
      "adminPassword",
      t("fields.setup.password"),
      "adminPasswordConfirm",
      t("fields.setup.confirm_password"),
    ),
  ] as const satisfies readonly Field[];

export const getSetupForm = defineFieldsForm(getSetupFields);

/**
 * Change password form field definitions (per-request builder)
 */
/* jscpd:ignore-start -- declarative password form fields matching getSetupFields */
const getChangePasswordFields = () =>
  [
    {
      autocomplete: "current-password",
      label: t("fields.change_password.current"),
      name: "currentPassword",
      required: true,
      type: "password",
    },
    ...newPasswordFields(
      "newPassword",
      t("fields.change_password.new"),
      "newPasswordConfirm",
      t("fields.change_password.confirm"),
    ),
  ] as const satisfies readonly Field[];
/* jscpd:ignore-end */

export const getChangePasswordForm = () =>
  defineForm({
    fields: getChangePasswordFields(),
    validate: ({ newPassword, newPasswordConfirm }) => {
      if (newPassword.length < PASSWORD_MIN_LENGTH) {
        return t("error.new_password_min");
      }
      if (newPassword !== newPasswordConfirm) {
        return t("error.new_passwords_mismatch");
      }
      return null;
    },
  });

/** A required payment-provider credential field: never autofilled, always
 * carries a hint, and (when given) a placeholder. `type` is "password" for
 * secret keys/tokens and "text" for public ids like a location or merchant
 * code. Password-type fields declare their own cap because the free-text
 * default no longer covers password inputs. */
const secretField = ({
  hint,
  label,
  name,
  placeholder,
  type = "password",
}: {
  hint: string;
  label: string;
  name: string;
  placeholder?: string;
  type?: "password" | "text";
}): Field => ({
  autocomplete: "off",
  hint,
  label,
  maxlength: MAX_INPUT_LENGTH,
  name,
  ...(placeholder !== undefined && { placeholder }),
  required: true,
  type,
});

/** One credential, named by the locale key its wording lives under: `<key>` is
 * the label, `<key>_hint` the hint, and `<key>_placeholder` the placeholder
 * when the catalog carries one. A credential with no example to show says so
 * with `noPlaceholder`. */
const credentialField = (
  key: string,
  name: string,
  extra: { noPlaceholder?: true; type?: "text" } = {},
): Field =>
  secretField({
    hint: t(`${key}_hint`),
    label: t(key),
    name,
    ...(extra.noPlaceholder ? {} : { placeholder: t(`${key}_placeholder`) }),
    ...(extra.type && { type: extra.type }),
  });

/** The key + id pair a credentials form asks for: the provider's secret or
 * key field first, then one plain-text id field. */
type CredentialPair = {
  idField: { keyLabel: string; name: string };
  provider: keyof typeof PAYMENT_PROVIDERS;
  secretKeyLabel: string;
};

const providerCredentialFields = ({
  idField,
  provider,
  secretKeyLabel,
}: CredentialPair): Field[] => [
  credentialField(
    `fields.${provider}.${secretKeyLabel}`,
    PAYMENT_PROVIDERS[provider].secretField,
  ),
  credentialField(`fields.${provider}.${idField.keyLabel}`, idField.name, {
    type: "text",
  }),
];

/** The same pair as the per-request builder a settings record holds, so the
 *  labels are read when the form renders. */
const providerCredentialFieldBuilder =
  (pair: CredentialPair): (() => Field[]) =>
  () =>
    providerCredentialFields(pair);

/** The Square access-token and location fields. */
export const squareAccessTokenFields = providerCredentialFieldBuilder({
  idField: { keyLabel: "location_id", name: "squareLocationId" },
  provider: "square",
  secretKeyLabel: "access_token",
});

/** The SumUp API-key and merchant-code fields. */
export const sumupFields = providerCredentialFieldBuilder({
  idField: { keyLabel: "merchant_code", name: "sumupMerchantCode" },
  provider: "sumup",
  secretKeyLabel: "api_key",
});

/**
 * Stripe key settings form field definitions (per-request builder)
 */
export const getStripeKeyFields = (): Field[] => [
  credentialField(
    "fields.stripe.secret_key",
    PAYMENT_PROVIDERS.stripe.secretField,
  ),
];

/**
 * Square webhook settings form field definitions (per-request builder)
 */
export const getSquareWebhookFields = (): Field[] => [
  credentialField("fields.square.webhook_key", "squareWebhookSignatureKey", {
    noPlaceholder: true,
  }),
];

const rolesWithoutAgents = {
  options: firstOf(
    AdminLevelSchema.options.filter((role) => role !== "agent"),
    "An owner must have a role to invite",
  ),
};

const getInviteUserFields = (canInviteAgent: boolean) =>
  [
    {
      ...getUsernameFieldBase(),
      hint: t("fields.user.username_hint"),
      validate: validateUsername,
    },
    {
      // A blank option leads so nothing is pre-selected. The role is required, so
      // an unchanged form is rejected ("Role is required") instead of silently
      // granting the first option (AdminLevelSchema lists owner first). The
      // operator must pick a role deliberately.
      invalidMessage: t("error.invalid_role"),
      label: t("fields.user.role"),
      name: "adminLevel",
      options: blankThenPicklistOptions(
        t("fields.user.role_placeholder"),
        canInviteAgent ? AdminLevelSchema : rolesWithoutAgents,
        "fields.user",
      ),
      required: true,
      type: "select",
    },
  ] as const satisfies readonly Field[];

export const getInviteUserForm = defineFieldsForm(getInviteUserFields);

export type InviteUserFormValues = FormValues<typeof getInviteUserForm>;
