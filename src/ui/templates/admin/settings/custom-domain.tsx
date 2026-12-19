// effects: pure
/**
 * Custom Domain form for the Domains settings page.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { settingsFormFieldAttributes } from "#shared/settings/forms.ts";
import type { AdvancedSettingsPageState } from "#templates/admin/settings/advanced-state.ts";
import { DomainPaymentWebhookWarning } from "#templates/admin/settings/domain-payment-warning.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import { TextField } from "#templates/components/text-field.tsx";

export const CustomDomainForm = (
  s: AdvancedSettingsPageState,
): JSX.Element | null =>
  s.bunnyCdnEnabled ? (
    <PageBlock>
      <AdminPostForm
        legend={t("settings.advanced.custom_domain")}
        {...settingsFormTarget("customDomain")}
      >
        <div class="prose">
          <p>
            <Raw html={t("settings.advanced.custom_domain_intro")} />
            {s.bunnySubdomain &&
              ` ${t("settings.advanced.custom_domain_with_subdomain")}`}
          </p>
        </div>
        <TextField
          label={t("settings.advanced.domain_label")}
          {...settingsFormFieldAttributes("customDomain", "customDomain")}
          placeholder={t("settings.advanced.custom_domain_placeholder")}
          type="text"
          value={s.customDomain}
        />
        <WritableOnly>
          <SubmitButton disabled={s.paymentProviderRecoveryNeeded} icon="save">
            {t("settings.advanced.save_custom_domain")}
          </SubmitButton>
        </WritableOnly>
        <DomainPaymentWebhookWarning {...s} />
      </AdminPostForm>

      {s.customDomain && (
        <AdminSaveForm
          layout="inline"
          {...settingsFormTarget("customDomainValidate")}
          disabled={s.paymentProviderRecoveryNeeded}
          submitIcon="check"
          submitLabel={t("settings.advanced.validate_custom_domain")}
        >
          {!s.customDomainLastValidated && (
            <article>
              <aside role="alert">
                <p>{t("settings.advanced.domain_not_validated")}</p>
              </aside>
            </article>
          )}
          <article>
            <aside>
              <p>{t("settings.advanced.domain_cname_intro")}</p>
              <ol>
                <li>{t("settings.advanced.domain_cname_step_open")}</li>
                <li>
                  {t("settings.advanced.domain_cname_step_record")}
                  <ul>
                    <li>
                      <strong>{t("settings.advanced.domain_col_type")}:</strong>{" "}
                      CNAME
                    </li>
                    <li>
                      <strong>{t("settings.advanced.domain_col_name")}:</strong>{" "}
                      <code>{s.customDomain}</code>
                    </li>
                    <li>
                      <strong>
                        {t("settings.advanced.domain_col_value")}:
                      </strong>{" "}
                      <code>{s.cdnHostname}</code>
                    </li>
                    <li>
                      <strong>{t("settings.advanced.domain_col_ttl")}:</strong>{" "}
                      3600
                    </li>
                  </ul>
                </li>
                <li>{t("settings.advanced.domain_cname_step_check")}</li>
              </ol>
            </aside>
          </article>
          {s.customDomainLastValidated && (
            <p>
              <small>
                {t("settings.advanced.domain_last_validated")}{" "}
                {s.customDomainLastValidated}
              </small>
            </p>
          )}
        </AdminSaveForm>
      )}
    </PageBlock>
  ) : null;
