// effects: pure
/**
 * Admin settings page template
 */

import { t } from "#i18n";
import type { EnabledFeatures } from "#shared/admin-features.ts";
import type { DashboardType } from "#shared/group-cards.ts";
import type { PaymentProviderMode } from "#shared/payment-provider-status.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import type { SettingChoice } from "#shared/settings/values.ts";
import type { SuperuserState } from "#shared/superuser.ts";
import { FeaturesTable } from "#templates/admin/features.tsx";
import { ChangePasswordForm } from "#templates/admin/settings/change-password.tsx";
import { HeaderImageForm } from "#templates/admin/settings/header-image.tsx";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import {
  PaymentProviderForm,
  ProviderCredentialsForm,
  SquareWebhookForm,
} from "#templates/admin/settings/payment.tsx";
import { ExistingPaymentProviderForm } from "#templates/admin/settings/payment-provider.tsx";
import { settingsForm } from "#templates/admin/settings/schema-form.tsx";
import { SuperuserForm } from "#templates/admin/settings/superuser.tsx";
import { SettingsGroups } from "#templates/components/settings-group.tsx";
import type { AdminSession, PaymentProviderType, Theme } from "#types";

/** The provider whose credentials form the page shows: the one taking new
 *  sales, or the one that owns the payments already taken. It also carries
 *  what the site's stored credentials for it say. */
export type ShownPaymentProvider = {
  /** Whether the credentials this provider needs are stored. */
  readonly configured: boolean;
  /** Which of the provider's estates those credentials point at. */
  readonly mode: PaymentProviderMode;
  readonly provider: PaymentProviderType;
};

/** @unread-fields schema-driven: settingsForm reads state fields through each
 * form definition. */
export type SettingsPageState = {
  paymentProvider: PaymentProviderType | null;
  paymentProviderRecoveryChoices: PaymentProviderType[];
  shownPaymentProvider: ShownPaymentProvider | null;
  /** The site's ISO currency code — decides which providers can be picked. */
  currency: string;
  squareWebhookConfigured: boolean;
  webhookUrl: string;
  bookingFee: string;
  taxMode: "none" | "add_to_total" | "calculate_from_total";
  taxRate: string;
  expectedTax: string;
  embedHosts: string;
  enabledFeatures: EnabledFeatures;
  termsAndConditions: string;
  businessEmail: string;
  theme: Theme;
  underlineLinks: boolean;
  dashboardType: DashboardType;
  headerImageUrl: string;
  storageEnabled: boolean;
  superuser: SuperuserState;
  calendarFeedsEnabled: boolean;
  calendarFeedsGroupBy: SettingChoice<"calendar_feeds_group_by">;
  chobbleCreditInEmails: boolean;
  chobbleCreditOnSite: boolean;
  siteFooter: string;
};

/**
 * Admin settings page. The forms run from most to least commonly configured, so
 * a new form goes in by how often an operator touches it.
 *
 * Country and locale are deliberately absent. They are set once during /setup
 * and are write-once after that, so only an edit to the database changes them.
 */
export const adminSettingsPage = (
  session: AdminSession,
  s: SettingsPageState,
): string =>
  settingsPage(t("settings.title"), "settings")(session, s.theme)(
    <SettingsGroups
      groups={{
        address: settingsForm(SETTINGS_FORMS.embedHosts, s),
        admin: (
          <>
            {settingsForm(SETTINGS_FORMS.dashboardType, s)}
            {settingsForm(SETTINGS_FORMS.calendarFeeds, s)}
          </>
        ),
        care: (
          <>
            <SuperuserForm superuser={s.superuser} />
            <ChangePasswordForm />
          </>
        ),
        look: (
          <>
            {HeaderImageForm(s)}
            {settingsForm(SETTINGS_FORMS.theme, s)}
            {settingsForm(SETTINGS_FORMS.siteFooter, s)}
            {settingsForm(SETTINGS_FORMS.promoteChobbleTickets, s)}
          </>
        ),
        messages: settingsForm(SETTINGS_FORMS.businessEmail, s),
        money: (
          <>
            {PaymentProviderForm(s)}
            {ExistingPaymentProviderForm(s)}
            {ProviderCredentialsForm(s)}
            {SquareWebhookForm(s)}
            {s.paymentProvider
              ? settingsForm(SETTINGS_FORMS.bookingFee, s)
              : null}
            {settingsForm(SETTINGS_FORMS.tax, s)}
            {settingsForm(SETTINGS_FORMS.terms, s)}
          </>
        ),
        offerings: <FeaturesTable enabledFeatures={s.enabledFeatures} />,
      }}
    />,
  );
