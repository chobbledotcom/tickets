// effects: pure
import type { SettingsGroupKey } from "#shared/admin-surface/settings-groups.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { FeaturesTable } from "#templates/admin/features.tsx";
import { ChangePasswordForm } from "#templates/admin/settings/change-password.tsx";
import { HeaderImageForm } from "#templates/admin/settings/header-image.tsx";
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
import { SuperuserForm } from "#templates/admin/settings/superuser.tsx";
import type { SettingsPageState } from "#templates/admin/settings.tsx";
import { SettingsFormsBlock } from "#templates/components/settings-forms-block.tsx";

/* jscpd:ignore-start -- static data, not code */
const MONEY_FORMS = [SETTINGS_FORMS.tax, SETTINGS_FORMS.terms] as const;
const LOOK_FORMS = [
  SETTINGS_FORMS.theme,
  SETTINGS_FORMS.siteFooter,
  SETTINGS_FORMS.promoteChobbleTickets,
] as const;
const ADMIN_FORMS = [
  SETTINGS_FORMS.dashboardType,
  SETTINGS_FORMS.calendarFeeds,
] as const;
/* jscpd:ignore-end */

const moneyForms = (s: SettingsPageState): JSX.Element => (
  <SettingsFormsBlock
    custom={[
      PaymentProviderForm(s),
      ExistingPaymentProviderForm(s),
      ProviderCredentialsForm(s),
      SquareWebhookForm(s),
      s.paymentProvider ? settingsForm(SETTINGS_FORMS.bookingFee, s) : null,
    ]}
    forms={settingsForms(MONEY_FORMS, s)}
  />
);

const lookForms = (s: SettingsPageState): JSX.Element => (
  <SettingsFormsBlock
    custom={[HeaderImageForm(s)]}
    forms={settingsForms(LOOK_FORMS, s)}
  />
);

const careForms = (s: SettingsPageState): JSX.Element => (
  <>
    <SuperuserForm superuser={s.superuser} />
    <ChangePasswordForm />
  </>
);

/* jscpd:ignore-start -- static theme table, not code */
const SETTINGS_THEME_FORMS: Record<
  SettingsGroupKey,
  (s: SettingsPageState) => JSX.Element | null
> = {
  address: (s) => settingsForm(SETTINGS_FORMS.embedHosts, s),
  admin: (s) => settingsForms(ADMIN_FORMS, s),
  bookings: () => null,
  care: careForms,
  look: lookForms,
  messages: (s) => settingsForm(SETTINGS_FORMS.businessEmail, s),
  money: moneyForms,
  offerings: (s) => <FeaturesTable enabledFeatures={s.enabledFeatures} />,
};
/* jscpd:ignore-end */

/** Build a reader for one theme's forms from a table. */
export const themeFormsOf =
  <State,>(table: Record<SettingsGroupKey, (s: State) => JSX.Element | null>) =>
  (group: SettingsGroupKey, state: State): JSX.Element | null =>
    table[group](state);

export const settingsThemeForms = themeFormsOf(SETTINGS_THEME_FORMS);
