/**
 * Admin settings page rendering - GET /admin/settings and
 * GET /admin/settings-advanced, plus the state-gathering they depend on.
 * Owner-only access.
 */

import { getAdminFeatureUsage } from "#db/admin-features.ts";
import { redirectCount } from "#db/redirects.ts";
import { settingsRead } from "#db/settings/read.ts";
import { serializeTaxPolicy } from "#db/settings/tax.ts";
import type { AuthSession } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, redirectResponse } from "#routes/response.ts";
import { pageGuardRun } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { enabledFeaturesWithUsage } from "#shared/admin-features.ts";
import {
  SETTINGS_GROUPS,
  type SettingsGroupKey,
  settingsThemeHref,
} from "#shared/admin-surface/settings-groups.ts";
import { getCdnHostname } from "#shared/bunny-cdn.ts";
import {
  getBunnyDnsSubdomainSuffix,
  isBunnyCdnEnabled,
  isBunnyDnsEnabled,
} from "#shared/config.ts";
import { EMAIL_PROVIDER_LABELS, hostEmail } from "#shared/email.ts";
import { getEnv } from "#shared/env.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import type { Flash } from "#shared/flash-context.ts";
import {
  paymentProviderHasCredentials,
  paymentProviderMode,
} from "#shared/payment-provider-status.ts";
import { getPaymentWebhookUrl } from "#shared/payment-webhook-url.ts";
import { logisticsAgentRecord } from "#shared/records/logistics-agents.ts";
import { SCHEDULED_TASK_KEY_ENV } from "#shared/scheduled-keys.ts";
import { settingsFormThemeOrNull } from "#shared/settings/endpoints.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { getSuperuserState } from "#shared/superuser.ts";
import { taxRatePercent } from "#shared/tax/types.ts";
import type { ShownPaymentProvider } from "#templates/admin/settings.tsx";
import { adminSettingsIndexPage } from "#templates/admin/settings-index.tsx";
import { adminSettingsThemePage } from "#templates/admin/settings-theme.tsx";
import type { PaymentProviderType } from "#types";

/** The line a wallet configured through host env settings shows: its detail,
 *  or nothing when no host config stands behind the settings. */
const hostWalletLabel = (detail: string | undefined): string =>
  detail === undefined ? "" : `Host env (${detail})`;

/** The provider whose credentials form the settings page shows, and what the
 *  stored credentials for it say. Sales being off does not hide the form: the
 *  provider that owns the payments already taken still needs its keys. */
const shownPaymentProvider = (
  existing: PaymentProviderType | null,
): ShownPaymentProvider | null => {
  const provider = settingsRead.paymentProvider ?? existing;
  return provider === null
    ? null
    : {
        configured: paymentProviderHasCredentials(provider),
        mode: paymentProviderMode(provider),
        provider,
      };
};

/**
 * Gather all state needed to render the settings page.
 * All calls are independent, so we fetch them concurrently with Promise.all
 * to reduce sequential await overhead (especially for calls that decrypt).
 */
export const getSettingsPageState = async () => {
  const [superuser, featureUsage] = await Promise.all([
    getSuperuserState(),
    getAdminFeatureUsage(),
  ]);
  const existingPaymentProvider = existingPaymentProviderState();
  const tax = settingsRead.tax;
  return {
    /* jscpd:ignore-start -- flat settings page state projection */
    bookingFee: settingsRead.bookingFee,
    businessEmail: settingsRead.businessEmail,
    calendarFeedsEnabled: settingsRead.calendarFeedsEnabled,
    calendarFeedsGroupBy: settingsRead.calendarFeedsGroupBy,
    chobbleCreditInEmails: settingsRead.chobbleCreditInEmails,
    chobbleCreditOnSite: settingsRead.chobbleCreditOnSite,
    currency: settingsRead.currency,
    dashboardType: settingsRead.dashboardType,
    embedHosts: settingsRead.embedHosts,
    /* jscpd:ignore-end */
    enabledFeatures: enabledFeaturesWithUsage(
      settingsRead.features,
      featureUsage,
    ),
    expectedTax: serializeTaxPolicy(tax),
    headerImageUrl: settingsRead.headerImageUrl,
    paymentProvider: settingsRead.paymentProvider,
    paymentProviderRecoveryChoices: existingPaymentProvider.recoveryChoices,
    shownPaymentProvider: shownPaymentProvider(
      existingPaymentProvider.provider,
    ),
    siteFooter: settingsRead.siteFooter,
    squareWebhookConfigured: settingsRead.square.webhookSignatureKey !== "",
    storageEnabled: isStorageEnabled(),
    superuser,
    taxMode: tax.mode,
    taxRate: taxRatePercent(tax),
    termsAndConditions: settingsRead.terms,
    theme: settingsRead.theme,
    underlineLinks: settingsRead.underlineLinks,
    webhookUrl: getPaymentWebhookUrl(),
  };
};

/** The theme page that owns one flash form, or null when no page owns it. */
const NON_ENDPOINT_FORM_THEMES: Record<string, SettingsGroupKey> = {
  "settings-password": "care",
};

const themeOfForm = (formId: string): SettingsGroupKey | null =>
  settingsFormThemeOrNull(formId) ?? NON_ENDPOINT_FORM_THEMES[formId] ?? null;

const themeFromRequest = (request: Request): SettingsGroupKey | null => {
  const key = new URL(request.url).searchParams.get("theme");
  return SETTINGS_GROUPS.find((group) => group.key === key)?.key ?? null;
};

/** Render the settings index or one theme page. */
const renderSettingsPage = async (
  session: AuthSession,
  request: Request,
  flash: Flash,
): Promise<Response> => {
  const [subdomainPreview = "", subdomainPreviewFullDomain = ""] = flash.result
    ? flash.result.split("\n")
    : [];
  const theme = themeFromRequest(request);
  if (theme !== null) {
    const [settingsState, advancedState, logisticsAgents] = await Promise.all([
      getSettingsPageState(),
      getAdvancedSettingsPageState(
        subdomainPreview,
        subdomainPreviewFullDomain,
      ),
      theme === "bookings"
        ? logisticsAgentRecord.getAll()
        : Promise.resolve([]),
    ]);
    return htmlResponse(
      adminSettingsThemePage(session, theme, {
        advanced: advancedState,
        logisticsAgents,
        settings: settingsState,
      }),
    );
  }
  const formId = new URL(request.url).searchParams.get("form");
  const formTheme = formId === null ? null : themeOfForm(formId);
  if (formId !== null && formTheme !== null) {
    return redirectResponse(
      `${settingsThemeHref(formTheme)}&form=${encodeURIComponent(formId)}`,
    );
  }
  return htmlResponse(adminSettingsIndexPage(session, settingsRead.theme));
};

/** Gather state for the advanced settings page */
export const getAdvancedSettingsPageState = async (
  subdomainPreview: string,
  subdomainPreviewFullDomain: string,
) => {
  const bunnyCdnConfigured = isBunnyCdnEnabled();
  const bunnyDnsEnabled = isBunnyDnsEnabled();
  const confirmationTemplates = settingsRead.email.templateSet("confirmation");
  const adminTemplates = settingsRead.email.templateSet("admin");
  const cdnResult = bunnyCdnConfigured ? await getCdnHostname() : null;
  const existingPaymentProvider = existingPaymentProviderState();
  return {
    addressLookupApiKeyConfigured: settingsRead.addressLookup.hasKey,
    addressLookupProvider: settingsRead.addressLookup.provider,
    adminTemplates,
    appleWalletConfigured: settingsRead.appleWallet.hasDbConfig,
    appleWalletPassTypeId: settingsRead.appleWallet.passTypeId,
    appleWalletTeamId: settingsRead.appleWallet.teamId,
    attendeeColumnOrder: settingsRead.attendeeColumnOrder,
    bunnyCdnEnabled: bunnyCdnConfigured,
    bunnyDnsEnabled,
    bunnyDnsSubdomainSuffix: getBunnyDnsSubdomainSuffix(),
    bunnySubdomain: settingsRead.bunnySubdomain,
    businessEmail: settingsRead.businessEmail,
    cdnHostname: cdnResult?.ok ? cdnResult.hostname : "",
    confirmationTemplates,
    customCss: settingsRead.customCss,
    customDomain: settingsRead.customDomain,
    customDomainLastValidated: settingsRead.customDomainLastValidated,
    emailApiKeyConfigured: settingsRead.email.hasApiKey,
    emailFromAddress: settingsRead.email.fromAddress,
    emailProvider: settingsRead.email.provider,
    existingPaymentProvider: existingPaymentProvider.provider,
    externalOrderEnabled: settingsRead.externalOrderEnabled,
    googleWalletConfigured: settingsRead.googleWallet.hasDbConfig,
    googleWalletIssuerId: settingsRead.googleWallet.issuerId,
    googleWalletServiceAccountEmail:
      settingsRead.googleWallet.serviceAccountEmail,
    hostAppleWalletLabel: hostWalletLabel(
      settingsRead.appleWallet.hostConfig?.passTypeId,
    ),
    hostEmailLabel: (() => {
      const hostConfig = hostEmail.getHostConfig();
      if (!hostConfig) return "";
      const label = EMAIL_PROVIDER_LABELS[hostConfig.provider];
      return `Host ${label} (${hostConfig.fromAddress})`;
    })(),
    hostGoogleWalletLabel: hostWalletLabel(
      settingsRead.googleWallet.hostConfig?.issuerId,
    ),
    listingColumnOrder: settingsRead.listingColumnOrder,
    logisticsEnabled: settingsRead.features.logistics,
    logisticsRunSheetBody: settingsRead.logisticsRunSheetBody,
    logisticsRunSheetHeading: settingsRead.logisticsRunSheetHeading,
    paymentProviderRecoveryNeeded:
      existingPaymentProvider.recoveryChoices.length > 0,
    redirectCount: redirectCount(),
    scheduledTaskKey: getEnv(SCHEDULED_TASK_KEY_ENV),
    showPublicApi: settingsRead.showPublicApi,
    smsGatewayBaseUrl: settingsRead.smsGatewayBaseUrl,
    smsGatewayPassphraseConfigured: settingsRead.smsGateway.hasPassphrase,
    smsGatewayPasswordConfigured: settingsRead.smsGateway.hasPassword,
    smsGatewayUsername: settingsRead.smsGatewayUsername,
    smsGatewayWebhookConfigured: settingsRead.smsGateway.hasWebhookSecret,
    subdomainPreview,
    subdomainPreviewFullDomain,
    theme: settingsRead.theme,
  };
};

/**
 * Handle GET /admin/settings - owner only
 */
export const handleAdminSettingsGet: TypedRouteHandler<
  "GET /admin/settings"
> = (request) =>
  pageGuardRun("/admin/settings", request, (session) =>
    renderSettingsPage(session, request, applyFlash(request)),
  );

/**
 * Handle GET /admin/settings-advanced - owner only. The theme pages replace
 * this page, so old links and form replies move to the theme that owns the
 * form.
 */
export const handleAdminSettingsAdvancedGet: TypedRouteHandler<
  "GET /admin/settings-advanced"
> = (request) =>
  pageGuardRun("/admin/settings-advanced", request, () => {
    const formId = new URL(request.url).searchParams.get("form");
    const theme = formId === null ? null : themeOfForm(formId);
    return Promise.resolve(
      redirectResponse(
        formId !== null && theme !== null
          ? `${settingsThemeHref(theme)}&form=${encodeURIComponent(formId)}`
          : "/admin/settings",
      ),
    );
  });
