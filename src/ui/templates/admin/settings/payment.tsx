// effects: pure
/**
 * The payment-provider choice, the one credentials form every provider uses,
 * and Square's separate webhook-key form.
 */

import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { renderField, renderFields } from "#shared/forms/rendering.tsx";
import type { PaymentProviderMode } from "#shared/payment-provider-status.ts";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
  providerCurrencyBlock,
} from "#shared/payment-providers.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import { validateSquareLocationId } from "#shared/square-validation.ts";
import { guideHref } from "#templates/admin/guide-footer.tsx";
import type {
  SettingsPageState,
  ShownPaymentProvider,
} from "#templates/admin/settings/state.ts";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import {
  getSquareWebhookFields,
  getStripeKeyFields,
  squareAccessTokenFields,
  sumupFields,
} from "#templates/fields/admin.ts";
import type { PaymentProviderType } from "#types";

/** One payment-provider choice, switched off with a reason when the site
 *  currency rules it out. Currency is write-once at setup, so a provider
 *  already in use can never be switched off underneath the operator. */
const ProviderOption = ({
  currency,
  id,
  selected,
}: {
  currency: string;
  id: PaymentProviderType;
  selected: boolean;
}): JSX.Element => {
  const currencyBlock = providerCurrencyBlock(id, currency);
  return (
    <RadioOption
      checked={selected}
      disabled={currencyBlock !== null}
      name="paymentProvider"
      value={id}
    >
      {PAYMENT_PROVIDERS[id].label}
      {currencyBlock && <small class="notice">{currencyBlock}</small>}
    </RadioOption>
  );
};

export const PaymentProviderForm = (s: SettingsPageState): JSX.Element => (
  <AdminSaveForm
    legend={t("settings.payment_provider")}
    {...settingsFormTarget("paymentProvider")}
    submitLabel={t("settings.save_payment_provider")}
  >
    <div class="prose">
      <p>{t("settings.payment_provider_hint")}</p>
    </div>
    <div class="radios">
      <RadioOption
        checked={!s.paymentProvider}
        name="paymentProvider"
        value="none"
      >
        {t("settings.payment_none")}
      </RadioOption>
      {PAYMENT_PROVIDER_IDS.map((id) => (
        <ProviderOption
          currency={s.currency}
          id={id}
          selected={s.paymentProvider === id}
        />
      ))}
    </div>
  </AdminSaveForm>
);

type CredentialsView = (
  state: SettingsPageState,
  shown: ShownPaymentProvider,
) => JSX.Element;

const squareInputs: CredentialsView = (
  { squareLocationId, squareSandboxDraft },
  { configured, mode },
) => {
  const storedSandbox = mode === "sandbox";
  const sandbox = squareSandboxDraft ?? storedSandbox;
  const sameMode = sandbox === storedSandbox;
  const token = configured && sameMode ? MASK_SENTINEL : "";
  const location =
    !sameMode || validateSquareLocationId(squareLocationId)
      ? ""
      : squareLocationId;
  return (
    <>
      {squareAccessTokenFields().map((field) => (
        <Raw
          html={renderField(
            field,
            field.type === "password" ? token : location,
          )}
        />
      ))}
      <label>
        <input checked={sandbox} name="squareSandbox" type="checkbox" />
        {t("settings.square.sandbox_mode")}
      </label>
    </>
  );
};

const standardInputs =
  (fields: () => Parameters<typeof renderFields>[0]): CredentialsView =>
  (_state, { configured, provider }) => {
    const { secretField } = PAYMENT_PROVIDERS[provider];
    return (
      <Raw
        html={renderFields(
          fields(),
          configured ? { [secretField]: MASK_SENTINEL } : {},
        )}
      />
    );
  };

const CREDENTIALS_VIEW: Record<PaymentProviderType, CredentialsView> = {
  square: squareInputs,
  stripe: standardInputs(getStripeKeyFields),
  sumup: standardInputs(sumupFields),
};

/** What the notice says about each estate, or nothing when the stored
 *  credentials do not name one. */
const MODE_NOTICE: Record<PaymentProviderMode, string | null> = {
  live: "settings.provider.mode_live",
  sandbox: "settings.provider.mode_sandbox",
  test: "settings.provider.mode_test",
  unknown: null,
};

/** Which estate the stored credentials point at. Only live money is not a
 *  warning, so every other estate is styled as one. */
const ModeNotice = ({
  mode,
  provider,
}: {
  mode: PaymentProviderMode;
  provider: PaymentProviderType;
}): JSX.Element | null => {
  const key = MODE_NOTICE[mode];
  return key === null ? null : (
    <p class={mode === "live" ? "notice" : "notice warning"}>
      <Raw
        html={t(key, {
          provider: escapeHtml(PAYMENT_PROVIDERS[provider].label),
        })}
      />
    </p>
  );
};

/** The credentials form of whichever provider the page shows. Route, form id
 *  and test-button ids all come from the provider's own name, so
 *  CREDENTIALS_VIEW above is the only place this form names a provider. */
export const ProviderCredentialsForm = (
  s: SettingsPageState,
): JSX.Element | null => {
  const shown = s.shownPaymentProvider;
  if (shown === null) return null;
  const { configured, mode, provider } = shown;
  const { label } = PAYMENT_PROVIDERS[provider];
  return (
    <AdminPostForm
      legend={t("settings.provider.heading", { provider: label })}
      {...settingsFormTarget(provider)}
    >
      <div class="prose">
        <p>
          {configured
            ? t("settings.provider.configured_hint", { provider: label })
            : t("settings.provider.not_configured_hint", { provider: label })}
        </p>
      </div>
      {configured && <ModeNotice mode={mode} provider={provider} />}
      {/* jscpd:ignore-start -- guide link matches SquareWebhookForm below */}
      <p>
        <small>
          <a href={guideHref("payment-setup")}>
            {t("settings.provider.guide_link")}
          </a>
        </small>
      </p>
      {/* jscpd:ignore-end */}
      {CREDENTIALS_VIEW[provider](s, shown)}
      <WritableOnly>
        <footer>
          <SubmitButton icon="save">
            {t("settings.provider.update_credentials", { provider: label })}
          </SubmitButton>
          {configured && (
            <button
              class="secondary"
              data-testing={t("settings.connection.testing")}
              id={`${provider}-test-btn`}
              type="button"
            >
              {t("settings.provider.test_connection")}
            </button>
          )}
        </footer>
      </WritableOnly>
      <div
        class="hidden"
        data-failed={t("settings.connection.failed")}
        id={`${provider}-test-result`}
      />
    </AdminPostForm>
  );
};

/** Square's webhook signature key, asked for once its access token is
 *  stored. No other provider needs a key pasted in by hand. */
export const SquareWebhookForm = (s: SettingsPageState): JSX.Element | null => {
  const shown = s.shownPaymentProvider;
  return shown?.provider === "square" && shown.configured ? (
    <AdminSaveForm
      legend={t("settings.square.webhook_heading")}
      {...settingsFormTarget("squareWebhook")}
      submitLabel={t("settings.square.update_webhook_key")}
    >
      <div class="prose">
        <p>
          <a href={guideHref("payment-setup")}>
            {t("settings.square.webhook_guide_link")}
          </a>
        </p>
      </div>
      <article>
        <aside>
          <p>{t("settings.square.webhook_instructions")}</p>
          <Raw
            html={t("settings.square.webhook_steps_html", {
              webhookUrl: escapeHtml(s.webhookUrl),
            })}
          />
        </aside>
      </article>
      <p>
        {s.squareWebhookConfigured
          ? t("settings.square.webhook_configured_hint")
          : t("settings.square.webhook_not_configured_hint")}
      </p>
      <Raw
        html={renderFields(
          getSquareWebhookFields(),
          s.squareWebhookConfigured
            ? { squareWebhookSignatureKey: MASK_SENTINEL }
            : {},
        )}
      />
    </AdminSaveForm>
  ) : null;
};
