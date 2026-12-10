/**
 * Admin advanced settings page template
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AddressLookupSetting } from "#shared/address-lookup/types.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { ResetDatabaseForm } from "#templates/admin/database-reset.tsx";
import { CustomDomainForm } from "#templates/admin/settings/custom-domain.tsx";
import { EmailNotificationsForm } from "#templates/admin/settings/email.tsx";
import { AdminEmailTemplateForm } from "#templates/admin/settings/email-tpl-admin.tsx";
import { ConfirmationEmailTemplateForm } from "#templates/admin/settings/email-tpl-confirmation.tsx";
import { LogisticsRunSheetTemplateForm } from "#templates/admin/settings/logistics-run-sheet.tsx";
import { settingsPage } from "#templates/admin/settings/page-shell.tsx";
import { settingsForm } from "#templates/admin/settings/schema-form.tsx";
import { HostSubdomainForm } from "#templates/admin/settings/subdomain.tsx";
import { SettingsGroups } from "#templates/components/settings-group.tsx";
import type { EmailContent } from "#templates/email/shared.ts";
import type { AdminSession, PaymentProviderType, Theme } from "#types";

/** @unread-fields schema-driven: settingsForm reads state fields through each
 * form definition, including the wallet and SMS gateway forms. */
export type AdvancedSettingsPageState = {
  addressLookupProvider: AddressLookupSetting;
  addressLookupApiKeyConfigured: boolean;
  showPublicApi: boolean;
  externalOrderEnabled: boolean;
  emailProvider: string;
  emailApiKeyConfigured: boolean;
  emailFromAddress: string;
  hostEmailLabel: string;
  businessEmail: string;
  confirmationTemplates: EmailContent;
  adminTemplates: EmailContent;
  bunnyCdnEnabled: boolean;
  bunnyDnsEnabled: boolean;
  bunnySubdomain: string;
  bunnyDnsSubdomainSuffix: string;
  subdomainPreview: string;
  subdomainPreviewFullDomain: string;
  customCss: string;
  customDomain: string;
  customDomainLastValidated: string;
  cdnHostname: string;
  appleWalletConfigured: boolean;
  appleWalletPassTypeId: string;
  appleWalletTeamId: string;
  hostAppleWalletLabel: string;
  googleWalletConfigured: boolean;
  googleWalletIssuerId: string;
  googleWalletServiceAccountEmail: string;
  hostGoogleWalletLabel: string;
  theme: Theme;
  listingColumnOrder: string;
  attendeeColumnOrder: string;
  /** The logistics feature decides whether the run-sheet template boxes show,
   * because the run sheet is the only page that renders them. */
  logisticsEnabled: boolean;
  logisticsRunSheetBody: string;
  logisticsRunSheetHeading: string;
  existingPaymentProvider: PaymentProviderType | null;
  paymentProviderRecoveryNeeded: boolean;
  /** How many redirects exist. A stored setting gives it, so the page reads
   *  no table. */
  redirectCount: number;
  smsGatewayUsername: string;
  smsGatewayBaseUrl: string;
  smsGatewayPasswordConfigured: boolean;
  smsGatewayPassphraseConfigured: boolean;
  smsGatewayWebhookConfigured: boolean;
  scheduledTaskKey: string | undefined;
};

/** One form on the advanced settings page, built from the page state. */
export type AdvancedSettingsSection = (
  s: AdvancedSettingsPageState,
) => JSX.Element;

/** One titled note of plain paragraphs. */
const Note = ({
  children,
  title,
}: {
  children: Child;
  title: string;
}): JSX.Element => (
  <article class="prose">
    <h2>{title}</h2>
    {children}
  </article>
);

export const adminAdvancedSettingsPage = (
  session: AdminSession,
  s: AdvancedSettingsPageState,
): string =>
  settingsPage(t("settings.advanced.title"), "settingsAdvanced")(
    session,
    s.theme,
  )(
    <>
      <article>
        <aside>
          <p>{t("settings.advanced.warning")}</p>
        </aside>
      </article>

      <SettingsGroups
        groups={{
          address: (
            <>
              {HostSubdomainForm(s)}
              {CustomDomainForm(s)}
              {[SETTINGS_FORMS.showPublicApi, SETTINGS_FORMS.externalOrder].map(
                (form) => settingsForm(form, s),
              )}
              <Note title={t("settings.advanced.redirects_title")}>
                <p>{t("settings.advanced.redirects_intro")}</p>
                <p>
                  {t("settings.advanced.redirects_count", {
                    count: s.redirectCount,
                  })}
                </p>
                <p>
                  <a href={adminPattern("redirects")}>
                    {t("settings.advanced.redirects_link")}
                  </a>
                </p>
              </Note>
            </>
          ),
          admin: (
            <>
              {settingsForm(SETTINGS_FORMS.listingColumnOrder, s)}
              {settingsForm(SETTINGS_FORMS.attendeeColumnOrder, s)}
            </>
          ),
          care: (
            <>
              <Note title={t("settings.advanced.scheduled_title")}>
                <p>{t("settings.advanced.scheduled_intro")}</p>
                {s.scheduledTaskKey ? (
                  <code>{s.scheduledTaskKey}</code>
                ) : (
                  <p>{t("settings.advanced.scheduled_unset")}</p>
                )}
              </Note>

              <ResetDatabaseForm {...settingsFormTarget("resetDatabase")} />
            </>
          ),
          look: settingsForm(SETTINGS_FORMS.customCss, s),
          messages: (
            <>
              {EmailNotificationsForm(s)}
              {ConfirmationEmailTemplateForm(s)}
              {AdminEmailTemplateForm(s)}
              {[
                SETTINGS_FORMS.googleWallet,
                SETTINGS_FORMS.appleWallet,
                SETTINGS_FORMS.smsGateway,
              ].map((form) => settingsForm(form, s))}
            </>
          ),
          money: settingsForm(SETTINGS_FORMS.addressLookup, s),
          ...(s.logisticsEnabled
            ? { bookings: LogisticsRunSheetTemplateForm(s) }
            : {}),
        }}
      />
    </>,
  );
