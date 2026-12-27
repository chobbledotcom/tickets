// effects: pure
/**
 * Host Subdomain form for the Domains settings page.
 */

import { t } from "#i18n";
import type { SafeHtml } from "#jsx/jsx-runtime.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { settingsFormFieldAttributes } from "#shared/settings/forms.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings/advanced-state.ts";
import { DomainPaymentWebhookWarning } from "#templates/admin/settings/domain-payment-warning.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";
import { ProseIntro } from "#templates/components/prose-heading.tsx";
import { SUBDOMAIN_INPUT_PATTERN } from "#templates/fields/ticket.ts";

const SubdomainIntroProse = (): SafeHtml =>
  ProseIntro({ html: t("settings.subdomain.intro") });

const SubdomainFormContent = (s: AdvancedSettingsPageState): SafeHtml => {
  if (s.bunnySubdomain) {
    return (
      <>
        <p>
          {t("settings.subdomain.available_at")}{" "}
          <a href={`https://${s.bunnySubdomain}`}>
            <strong>{s.bunnySubdomain}</strong>
          </a>
          . {!s.customDomain && t("settings.subdomain.also_custom")}
        </p>
        <p>
          <small>{t("settings.subdomain.permanent")}</small>
        </p>
      </>
    );
  }
  if (s.subdomainPreview) {
    return (
      <>
        {SubdomainIntroProse()}
        <p>
          <strong>{s.subdomainPreviewFullDomain}</strong>{" "}
          {t("settings.subdomain.is_available")}
        </p>
        <input name="subdomain" type="hidden" value={s.subdomainPreview} />
        <DomainPaymentWebhookWarning {...s} />
        <CheckboxLabel
          checked={false}
          label={` ${t("settings.subdomain.confirm_registration")}`}
          name="save"
          value="1"
        />
        <WritableOnly>
          <footer>
            <SubmitButton
              disabled={s.paymentProviderRecoveryNeeded}
              icon="plus"
            >
              {t("settings.subdomain.register_button")}
            </SubmitButton>
            <a
              class="btn secondary"
              href="/admin/settings/domains#settings-host-subdomain"
            >
              {t("common.cancel")}
            </a>
          </footer>
        </WritableOnly>
      </>
    );
  }
  return (
    <>
      {SubdomainIntroProse()}
      <label>
        {t("settings.subdomain.subdomain_label")}
        <input
          autocomplete="off"
          {...settingsFormFieldAttributes("hostSubdomain", "subdomain")}
          pattern={SUBDOMAIN_INPUT_PATTERN}
          placeholder={t("settings.subdomain.subdomain_placeholder")}
          type="text"
        />
        <span class="muted">{s.bunnyDnsSubdomainSuffix}</span>
      </label>
      <DomainPaymentWebhookWarning {...s} />
      <WritableOnly>
        <SubmitButton icon="search">
          {t("settings.subdomain.check_button")}
        </SubmitButton>
      </WritableOnly>
    </>
  );
};

export const HostSubdomainForm = (
  s: AdvancedSettingsPageState,
): JSX.Element | null =>
  s.bunnyDnsEnabled ? (
    <AdminPostForm
      legend={t("settings.subdomain.heading")}
      {...settingsFormTarget("hostSubdomain")}
    >
      {SubdomainFormContent(s)}
    </AdminPostForm>
  ) : null;
