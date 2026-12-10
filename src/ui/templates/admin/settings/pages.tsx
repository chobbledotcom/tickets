import { t } from "#i18n";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import {
  EMAIL_TEMPLATES_ADMIN_PATH,
  type EmailTemplateTab,
  SETTINGS_PAGES,
  type SettingsPageKey,
  settingsDestinationId,
  settingsPagePath,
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
  SettingsAside,
  SettingsTabStrip,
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
import { ProseTitle } from "#templates/components/prose-titled.tsx";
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
const ADVANCED_WALLET_FORMS = [
  SETTINGS_FORMS.googleWallet,
  SETTINGS_FORMS.appleWallet,
] as const;
const EMBED_FORMS = [
  SETTINGS_FORMS.externalOrder,
  SETTINGS_FORMS.embedHosts,
] as const;
const TABLE_COLUMN_FORMS = [
  SETTINGS_FORMS.listingColumnOrder,
  SETTINGS_FORMS.attendeeColumnOrder,
] as const;
/* jscpd:ignore-end */

const EMAIL_TEMPLATE_TABS: readonly (readonly [
  EmailTemplateTab,
  string,
  string,
])[] = [
  [
    "confirmation",
    settingsPagePath("emailTemplates"),
    "settings.email_templates.tab_confirmation",
  ],
  ["admin", EMAIL_TEMPLATES_ADMIN_PATH, "settings.email_templates.tab_admin"],
];

const emailTemplatesBody = (
  advanced: AdvancedSettingsPageState,
  tab: EmailTemplateTab,
): JSX.Element => (
  <>
    <SettingsTabStrip active={tab} tabs={EMAIL_TEMPLATE_TABS} />
    {tab === "admin"
      ? AdminEmailTemplateForm(advanced)
      : ConfirmationEmailTemplateForm(advanced)}
  </>
);

const advancedBody = (advanced: AdvancedSettingsPageState): JSX.Element => (
  <>
    <SettingsAside messageKey="settings.advanced.warning" />
    <SettingsFormsBlock
      custom={[EmailNotificationsForm(advanced)]}
      forms={settingsForms(ADVANCED_WALLET_FORMS, advanced)}
    />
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

const singleForm =
  (definition: (typeof SETTINGS_FORMS)[keyof typeof SETTINGS_FORMS]) =>
  (state: SettingsViewState): JSX.Element =>
    settingsForm(definition, mergedState(state));

const PAGE_BODIES: Record<
  SettingsPageKey,
  (state: SettingsViewState, emailTab: EmailTemplateTab) => JSX.Element
> = {
  account: ({ settings }) => (
    <>
      <SuperuserForm superuser={settings.superuser} />
      <ChangePasswordForm />
    </>
  ),
  addressLookup: singleForm(SETTINGS_FORMS.addressLookup),
  advanced: ({ advanced }) => advancedBody(advanced),
  appearance: appearanceBody,
  businessEmail: singleForm(SETTINGS_FORMS.businessEmail),
  calendarFeeds: singleForm(SETTINGS_FORMS.calendarFeeds),
  dashboardType: singleForm(SETTINGS_FORMS.dashboardType),
  domains: ({ advanced }) => (
    <>
      {HostSubdomainForm(advanced)}
      {CustomDomainForm(advanced)}
    </>
  ),
  emailTemplates: ({ advanced }, emailTab) =>
    emailTemplatesBody(advanced, emailTab),
  embeds: (state) => settingsForms(EMBED_FORMS, mergedState(state)),
  features: ({ settings }) => (
    <FeaturesTable enabledFeatures={settings.enabledFeatures} />
  ),
  payment: ({ settings }) => paymentBody(settings),
  promoteChobbleTickets: singleForm(SETTINGS_FORMS.promoteChobbleTickets),
  showPublicApi: singleForm(SETTINGS_FORMS.showPublicApi),
  smsGateway: singleForm(SETTINGS_FORMS.smsGateway),
  tableColumns: ({ advanced }) => settingsForms(TABLE_COLUMN_FORMS, advanced),
  terms: singleForm(SETTINGS_FORMS.terms),
};

/** Render one flat settings page inside the settings shell. */
export const adminSettingsPage = (
  session: AdminSession,
  page: SettingsPageKey,
  state: SettingsViewState,
  emailTemplateTab: EmailTemplateTab = "confirmation",
): string => {
  const label = t(SETTINGS_PAGES[page].labelKey);
  return settingsPage(label, settingsDestinationId(page))(
    session,
    state.settings.theme,
  )(
    <>
      <ProseTitle as="div" level={1} title={label} />
      {PAGE_BODIES[page](state, emailTemplateTab)}
    </>,
  );
};
