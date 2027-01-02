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
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { SettingsFormsBlock } from "#templates/components/settings-forms-block.tsx";
import type { AdvancedSettingsPageState } from "./advanced-state.ts";
import { ChangePasswordForm } from "./change-password.tsx";
import { CustomDomainForm } from "./custom-domain.tsx";
import { ResetDatabaseForm } from "./database-reset.tsx";
import { EmailNotificationsForm } from "./email.tsx";
import { AdminEmailTemplateForm } from "./email-tpl-admin.tsx";
import { ConfirmationEmailTemplateForm } from "./email-tpl-confirmation.tsx";
import { FeaturesTable } from "./features.tsx";
import { HeaderImageForm } from "./header-image.tsx";
import { EmailsTabStrip, SettingsAside } from "./page-shell.tsx";
import {
  PaymentProviderForm,
  ProviderCredentialsForm,
  SquareWebhookForm,
} from "./payment.tsx";
import { ExistingPaymentProviderForm } from "./payment-provider.tsx";
import { settingsForm, settingsForms } from "./schema-form.tsx";
import type { SettingsPageState } from "./state.ts";
import { HostSubdomainForm } from "./subdomain.tsx";
import { SuperuserForm } from "./superuser.tsx";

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
  page: SettingsPageKey,
  state: SettingsViewState,
  emailTab: SettingsEmailTab = "business",
): string => {
  const label = t(SETTINGS_PAGES[page].labelKey);
  return renderAdminPageSpec({
    body: (
      <>
        <ProseHeading heading={label} />
        {PAGE_BODIES[page](state, emailTab)}
      </>
    ),
    guide: true,
    route: settingsDestinationId(page),
    title: label,
  });
};
