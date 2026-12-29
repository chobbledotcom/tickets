// effects: pure
/**
 * Public contact-preferences (unsubscribe / resubscribe / forget) page.
 *
 * Identifies the recipient only by the opaque contact hash from their link, so
 * the address is never shown. Actions are POSTs (a GET must never change
 * contact state — link prefetchers and scanners follow GETs).
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { Flash } from "#shared/forms/flash.tsx";
import type { UnsubscribeAction } from "#shared/forms/unsubscribe-action.ts";
import { flashProps } from "#templates/admin/admin-page-spec.tsx";
import { RawParagraph } from "#templates/components/prose-heading.tsx";
import { ProseSection } from "#templates/components/prose-section.tsx";
import { Layout } from "#templates/layout.tsx";

export type UnsubscribeState = {
  /** Opaque contact hash from the link, or null when missing/invalid. */
  hash: string | null;
  unsubscribed: boolean;
  success?: string | undefined;
  error?: string | undefined;
  info?: string | undefined;
};

/** A hidden form field paired with the form's submit button — the shared tail
 *  of the unsubscribe action forms and the admin check-in form. */
export const SubmitWithHidden = ({
  buttonClass,
  label,
  name,
  value,
}: {
  buttonClass?: string | undefined;
  label: Child;
  name: string;
  value: string;
}): JSX.Element => (
  <>
    <input name={name} type="hidden" value={value} />
    <button class={buttonClass} type="submit">
      {label}
    </button>
  </>
);

/** The action form — carries the hash and the action, never the address. */
const ToggleForm = ({
  hash,
  action,
  label,
  danger,
}: {
  hash: string;
  action: UnsubscribeAction;
  label: string;
  danger?: boolean;
}): JSX.Element => (
  <CsrfForm action="/unsubscribe" class="inline" id={`action-${action}`}>
    <input name="email" type="hidden" value={hash} />
    <SubmitWithHidden
      buttonClass={danger ? "danger" : undefined}
      label={label}
      name="action"
      value={action}
    />
  </CsrfForm>
);

const ForgetSection = ({ hash }: { hash: string }): JSX.Element => (
  <ProseSection title={t("unsubscribe.forget_heading")}>
    <p>{t("unsubscribe.forget_explainer")}</p>
    <ToggleForm
      action="forget"
      danger
      hash={hash}
      label={t("unsubscribe.forget_button")}
    />
  </ProseSection>
);

export const unsubscribePage = (state: UnsubscribeState): string => {
  const title = settingsRead.websiteTitle
    ? `${t("unsubscribe.email_preferences")} - ${settingsRead.websiteTitle}`
    : t("unsubscribe.email_preferences");
  return String(
    <Layout contentClassName="public-page" family="public" title={title}>
      <h1>{t("unsubscribe.email_preferences")}</h1>
      <Flash {...flashProps(state.error, state.success, state.info)} />
      {!state.hash ? (
        <div class="prose">
          <p>{t("unsubscribe.invalid_link")}</p>
        </div>
      ) : (
        <>
          <div class="prose">
            {state.unsubscribed ? (
              <>
                <RawParagraph html={t("unsubscribe.unsubscribed_message")} />
                <p>{t("unsubscribe.changed_mind")}</p>
              </>
            ) : (
              <p>{t("unsubscribe.subscribed_message")}</p>
            )}
            <ToggleForm
              action={state.unsubscribed ? "resubscribe" : "unsubscribe"}
              hash={state.hash}
              label={t(
                state.unsubscribed
                  ? "unsubscribe.resubscribe_button"
                  : "unsubscribe.unsubscribe_button",
              )}
            />
          </div>
          <ForgetSection hash={state.hash} />
        </>
      )}
    </Layout>,
  );
};
