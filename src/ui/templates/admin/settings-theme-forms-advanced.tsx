import { t } from "#i18n";
import type { SettingsGroupKey } from "#shared/admin-surface/settings-groups.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { ResetDatabaseForm } from "#templates/admin/database-reset.tsx";
import { CustomDomainForm } from "#templates/admin/settings/custom-domain.tsx";
import { EmailNotificationsForm } from "#templates/admin/settings/email.tsx";
import { AdminEmailTemplateForm } from "#templates/admin/settings/email-tpl-admin.tsx";
import { ConfirmationEmailTemplateForm } from "#templates/admin/settings/email-tpl-confirmation.tsx";
import { LogisticsRunSheetTemplateForm } from "#templates/admin/settings/logistics-run-sheet.tsx";
import {
  settingsForm,
  settingsForms,
} from "#templates/admin/settings/schema-form.tsx";
import { HostSubdomainForm } from "#templates/admin/settings/subdomain.tsx";
import type { AdvancedSettingsPageState } from "#templates/admin/settings-advanced.tsx";
import { themeFormsOf } from "#templates/admin/settings-theme-forms.tsx";
import { ProseTitle } from "#templates/components/prose-titled.tsx";
import { SettingsFormsBlock } from "#templates/components/settings-forms-block.tsx";

/* jscpd:ignore-start -- static data, not code */
const MESSAGE_FORMS = [
  SETTINGS_FORMS.googleWallet,
  SETTINGS_FORMS.appleWallet,
  SETTINGS_FORMS.smsGateway,
] as const;
const ADDRESS_FORMS = [
  SETTINGS_FORMS.showPublicApi,
  SETTINGS_FORMS.externalOrder,
] as const;
const ADMIN_FORMS = [
  SETTINGS_FORMS.listingColumnOrder,
  SETTINGS_FORMS.attendeeColumnOrder,
] as const;
/* jscpd:ignore-end */

const messageForms = (s: AdvancedSettingsPageState): JSX.Element => (
  <SettingsFormsBlock
    custom={[
      EmailNotificationsForm(s),
      ConfirmationEmailTemplateForm(s),
      AdminEmailTemplateForm(s),
    ]}
    forms={settingsForms(MESSAGE_FORMS, s)}
  />
);

const addressForms = (s: AdvancedSettingsPageState): JSX.Element => (
  <>
    <SettingsFormsBlock
      custom={[HostSubdomainForm(s), CustomDomainForm(s)]}
      forms={settingsForms(ADDRESS_FORMS, s)}
    />
    <ProseTitle
      as="article"
      level={2}
      title={t("settings.advanced.redirects_title")}
    >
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
    </ProseTitle>
  </>
);

const careForms = (s: AdvancedSettingsPageState): JSX.Element => (
  <>
    <ProseTitle
      as="article"
      level={2}
      title={t("settings.advanced.scheduled_title")}
    >
      <p>{t("settings.advanced.scheduled_intro")}</p>
      {s.scheduledTaskKey ? (
        <code>{s.scheduledTaskKey}</code>
      ) : (
        <p>{t("settings.advanced.scheduled_unset")}</p>
      )}
    </ProseTitle>

    <ResetDatabaseForm {...settingsFormTarget("resetDatabase")} />
  </>
);

/* jscpd:ignore-start -- static theme table, not code */
const ADVANCED_THEME_FORMS: Record<
  SettingsGroupKey,
  (s: AdvancedSettingsPageState) => JSX.Element | null
> = {
  address: addressForms,
  admin: (s) => settingsForms(ADMIN_FORMS, s),
  bookings: (s) =>
    s.logisticsEnabled ? LogisticsRunSheetTemplateForm(s) : null,
  care: careForms,
  look: (s) => settingsForm(SETTINGS_FORMS.customCss, s),
  messages: messageForms,
  money: (s) => settingsForm(SETTINGS_FORMS.addressLookup, s),
  offerings: () => null,
};
/* jscpd:ignore-end */

export const advancedThemeForms = themeFormsOf(ADVANCED_THEME_FORMS);
