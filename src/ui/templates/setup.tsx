// effects: pure
/**
 * Setup page templates - initial configuration
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { COUNTRIES, DEFAULT_COUNTRY } from "#shared/countries.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { Flash } from "#shared/forms/flash.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { SuccessCompletePage } from "#templates/components/success-complete-page.tsx";
import { getSetupForm } from "#templates/fields/admin.ts";
import { Layout } from "#templates/layout.tsx";
import { simplePublicPage } from "#templates/public/prose-page.tsx";

/* jscpd:ignore-start -- literal i18n agreement clauses */
const agreementClauses = (): readonly (readonly [string, string])[] => [
  [t("setup.agreement.controller_title"), t("setup.agreement.controller_text")],
  [t("setup.agreement.processor_title"), t("setup.agreement.processor_text")],
  [t("setup.agreement.encrypted_title"), t("setup.agreement.encrypted_text")],
  [
    t("setup.agreement.responsibilities_title"),
    t("setup.agreement.responsibilities_text"),
  ],
  [t("setup.agreement.breach_title"), t("setup.agreement.breach_text")],
  [t("setup.agreement.deletion_title"), t("setup.agreement.deletion_text")],
];
/* jscpd:ignore-end */

/**
 * Data Controller Agreement - displayed during setup
 * Users must accept these terms to complete setup
 */
const DataControllerAgreement = (): JSX.Element => (
  <fieldset class="agreement">
    <legend>{t("setup.agreement.title")}</legend>
    <p>{t("setup.agreement.intro")}</p>
    <ol>
      {agreementClauses().map(([title, text]) => (
        <li>
          <strong>{title}</strong> - {text}
        </li>
      ))}
    </ol>
    <p class="password-warning">{t("setup.agreement.password_warning")}</p>
    <div class="field">
      <label>
        <input name="acceptAgreement" required type="checkbox" value="yes" />
        {t("setup.agreement.accept")}
      </label>
    </div>
  </fieldset>
);

/**
 * Shared shell for the setup and join password forms. The page holds a titled
 * prose heading and intro, the flash message, and the rendered form fields.
 * Whatever extra controls and submit button the page adds arrive as
 * `children`.
 */
export const AuthFormPage = ({
  title,
  action,
  heading,
  intro,
  formHtml,
  error,
  children,
}: {
  title: string;
  action: string;
  heading: string;
  intro: string;
  formHtml: string;
  error?: string | undefined;
  children: JSX.Element[];
}): string =>
  String(
    <Layout family="system" title={title}>
      <CsrfForm action={action}>
        <ProseHeading heading={heading}>
          <p>{intro}</p>
        </ProseHeading>
        <Flash error={error} />
        <Raw html={formHtml} />
        {children}
      </CsrfForm>
    </Layout>,
  );

/**
 * Initial setup page
 */
export const setupPage = (
  error?: string,
  adminUsername: string | null = null,
  country: string = DEFAULT_COUNTRY,
): string =>
  AuthFormPage({
    action: "/setup/",
    children: [
      <div class="field">
        <label>
          {t("setup.country_label")}
          <select name="country" required>
            {Object.entries(COUNTRIES).map(([code, data]) => (
              <option selected={code === country} value={code}>
                {data.name} ({data.currency})
              </option>
            ))}
          </select>
        </label>
        <p class="hint">{t("setup.country_hint")}</p>
      </div>,
      <DataControllerAgreement />,
      <button type="submit">{t("setup.submit")}</button>,
    ],
    error,
    formHtml: getSetupForm().render({ adminUsername }),
    heading: t("setup.heading"),
    intro: t("setup.welcome"),
    title: t("setup.title"),
  });

export const setupConflictPage = (): string =>
  simplePublicPage(
    t("setup.complete.title"),
    t("setup.complete.title"),
    "system",
  )(
    <>
      <Flash error={t("setup.complete.conflict")} />
      <ActionButton href="/admin/login" icon="log-in">
        {t("setup.complete.login_link")}
      </ActionButton>
    </>,
  );

/**
 * Setup complete page
 */
export const setupCompletePage = (): string =>
  SuccessCompletePage({
    heading: t("setup.complete.heading"),
    loginLink: t("setup.complete.login_link"),
    messages: [t("setup.complete.message")],
    title: t("setup.complete.title"),
  });
