import { t } from "#i18n";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import type { SchemaSettingsFormConfig } from "#shared/settings/form-schema.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import {
  SETTINGS_PAGES,
  type SettingsEmailTab,
  type SettingsPageKey,
  settingsDestinationId,
} from "#shared/settings/pages.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings/advanced-state.ts";
import { ChangePasswordForm } from "#templates/admin/settings/change-password.tsx";
import { CustomDomainForm } from "#templates/admin/settings/custom-domain.tsx";
import { ResetDatabaseForm } from "#templates/admin/settings/database-reset.tsx";
import { EmailNotificationsForm } from "#templates/admin/settings/email.tsx";
import { AdminEmailTemplateForm } from "#templates/admin/settings/email-tpl-admin.tsx";
import { ConfirmationEmailTemplateForm } from "#templates/admin/settings/email-tpl-confirmation.tsx";
import { FeaturesTable } from "#templates/admin/settings/features.tsx";
import { HeaderImageForm } from "#templates/admin/settings/header-image.tsx";
import {
  EmailsTabStrip,
  SettingsAside,
  settingsPage,
} from "#templates/admin/settings/page-shell.tsx";
import {
  PaymentProviderForm,
  ProviderCredentialsForm,
  SquareWebhookForm,
} from "#templates/admin/settings/payment.tsx";
import { ExistingPaymentProviderForm } from "#templates/admin/settings/payment-provider.tsx";
import {
  settingsForm,
  settingsForms,
} from "#templates/admin/settings/schema-form.tsx";
import type { SettingsPageState } from "#templates/admin/settings/state.ts";
import { HostSubdomainForm } from "#templates/admin/settings/subdomain.tsx";
import { SuperuserForm } from "#templates/admin/settings/superuser.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { SettingsFormsBlock } from "#templates/components/settings-forms-block.tsx";
import type { AdminSession } from "#types";

export type SettingsViewState = {
  readonly advanced: AdvancedSettingsPageState;
  readonly settings: SettingsPageState;
};

/* jscpd:ignore-start -- static data, not code */
const APPEARANCE_FORMS = [
  SETTINGS_FORMS.theme,
  SETTINGS_FORMS.siteFooter,
] as const;
const ADVANCED_FORMS = [
  SETTINGS_FORMS.googleWallet,
  SETTINGS_FORMS.appleWallet,
  SETTINGS_FORMS.addressLookup,
  SETTINGS_FORMS.listingColumnOrder,
  SETTINGS_FORMS.attendeeColumnOrder,
  SETTINGS_FORMS.smsGateway,
  SETTINGS_FORMS.calendarFeeds,
  SETTINGS_FORMS.showPublicApi,
] as const;
const EMBED_FORMS = [
  SETTINGS_FORMS.externalOrder,
  SETTINGS_FORMS.embedHosts,
] as const;
/* jscpd:ignore-end */

const EMAIL_TAB_BODIES: Record<
  SettingsEmailTab,
  (state: SettingsViewState) => JSX.Element
> = {
  admin: ({ advanced }) => AdminEmailTemplateForm(advanced),
  business: ({ advanced, settings }) => (
    <>
      {settingsForm(SETTINGS_FORMS.businessEmail, settings)}
      {EmailNotificationsForm(advanced)}
    </>
  ),
  confirmation: ({ advanced }) => ConfirmationEmailTemplateForm(advanced),
};

const emailsBody = (
  state: SettingsViewState,
  tab: SettingsEmailTab,
): JSX.Element => (
  <>
    <EmailsTabStrip active={tab} />
    {EMAIL_TAB_BODIES[tab](state)}
  </>
);

const advancedBody = (state: SettingsViewState): JSX.Element => (
  <>
    <SettingsAside messageKey="settings.advanced.warning" />
    {settingsForms(ADVANCED_FORMS, mergedState(state))}
    <ResetDatabaseForm {...settingsFormTarget("resetDatabase")} />
  </>
);

const appearanceBody = ({
  advanced,
  settings,
}: SettingsViewState): JSX.Element => (
  <>
    <SettingsFormsBlock
      custom={[HeaderImageForm(settings)]}
      forms={settingsForms(APPEARANCE_FORMS, settings)}
    />
    {settingsForm(SETTINGS_FORMS.customCss, advanced)}
  </>
);

const paymentBody = (settings: SettingsPageState): JSX.Element => (
  <SettingsFormsBlock
    custom={[
      PaymentProviderForm(settings),
      ExistingPaymentProviderForm(settings),
      ProviderCredentialsForm(settings),
      SquareWebhookForm(settings),
      settings.paymentProvider
        ? settingsForm(SETTINGS_FORMS.bookingFee, settings)
        : null,
    ]}
    forms={settingsForm(SETTINGS_FORMS.tax, settings)}
  />
);

const mergedState = ({ advanced, settings }: SettingsViewState) => ({
  ...advanced,
  ...settings,
});

type SchemaSettingsForm = Extract<
  (typeof SETTINGS_FORMS)[keyof typeof SETTINGS_FORMS],
  SchemaSettingsFormConfig
>;

const singleForm =
  (definition: SchemaSettingsForm) =>
  (state: SettingsViewState): JSX.Element =>
    settingsForm(definition, mergedState(state));

const PAGE_BODIES: Record<
  SettingsPageKey,
  (state: SettingsViewState, emailTab: SettingsEmailTab) => JSX.Element
> = {
  account: ({ settings }) => (
    <>
      <SuperuserForm superuser={settings.superuser} />
      <ChangePasswordForm />
    </>
  ),
  advanced: advancedBody,
  appearance: appearanceBody,
  domains: ({ advanced }) => (
    <>
      {HostSubdomainForm(advanced)}
      {CustomDomainForm(advanced)}
    </>
  ),
  emails: emailsBody,
  embeds: (state) => settingsForms(EMBED_FORMS, mergedState(state)),
  features: ({ settings }) => (
    <FeaturesTable enabledFeatures={settings.enabledFeatures} />
  ),
  payment: ({ settings }) => paymentBody(settings),
  promoteChobbleTickets: singleForm(SETTINGS_FORMS.promoteChobbleTickets),
  terms: singleForm(SETTINGS_FORMS.terms),
  warehouse: singleForm(SETTINGS_FORMS.warehouse),
};

/** Render one flat settings page inside the settings shell. */
export const adminSettingsPage = (
  session: AdminSession,
  page: SettingsPageKey,
  state: SettingsViewState,
  emailTab: SettingsEmailTab = "business",
): string => {
  const label = t(SETTINGS_PAGES[page].labelKey);
  return settingsPage(label, settingsDestinationId(page))(
    session,
    state.settings.theme,
  )(
    <>
      <ProseHeading heading={label} />
      {PAGE_BODIES[page](state, emailTab)}
    </>,
  );
};
