/**
 * Admin settings page handlers — `GET /admin/settings` and each flat page
 * under `/admin/settings/<slug>`, plus the state loaders they read.
 */

import { getAdminFeatureUsage } from "#db/admin-features.ts";
import { settingsRead } from "#db/settings/read.ts";
import { serializeTaxPolicy } from "#db/settings/tax.ts";
import type { AuthSession } from "#features/auth.ts";
import { applyFlash } from "#features/csrf.ts";
import { htmlResponse, notFoundResponse } from "#features/response.ts";
import { pageGuardRun } from "#features/route-gates.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { enabledFeaturesWithUsage } from "#shared/admin-features.ts";
import { getCdnHostname } from "#shared/bunny-cdn.ts";
import {
  getBunnyDnsSubdomainSuffix,
  isBunnyCdnEnabled,
  isBunnyDnsEnabled,
  isDomainsEnabled,
} from "#shared/config.ts";
import { EMAIL_PROVIDER_LABELS } from "#shared/email/providers.ts";
import { hostEmail } from "#shared/email.ts";
import { existingPaymentProviderState } from "#shared/existing-payment-provider.ts";
import { getFlashFormId } from "#shared/flash-context.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import {
  paymentProviderHasCredentials,
  paymentProviderMode,
} from "#shared/payment-provider-status.ts";
import { getPaymentWebhookUrl } from "#shared/payment-webhook-url.ts";
import { settingsFormId } from "#shared/settings/endpoints.ts";
import {
  EMAILS_ADMIN_PATH,
  EMAILS_CONFIRMATION_PATH,
  type SettingsEmailTab,
  type SettingsPageKey,
  settingsPagePath,
} from "#shared/settings/pages.ts";
import { squareFields } from "#shared/square-validation.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import { getSuperuserState, type SuperuserState } from "#shared/superuser.ts";
import { taxRatePercent } from "#shared/tax/types.ts";
import { adminSettingsIndexPage } from "#templates/admin/settings/index.tsx";
import { adminSettingsPage } from "#templates/admin/settings/pages.tsx";
import type { ShownPaymentProvider } from "#templates/admin/settings/state.ts";
import type { PaymentProviderType } from "#types";

const NO_SUPERUSER: SuperuserState = { available: false };

/** The line a wallet configured through host env settings shows: its detail,
 *  or nothing when no host config stands behind the settings. */
const hostWalletLabel = (detail: string | undefined): string =>
  detail === undefined ? "" : `Host env (${detail})`;

/** The provider whose credentials form the settings page shows, and what the
 *  stored credentials for it say. */
const shownPaymentProvider = (
  existing: PaymentProviderType | null,
  forceSquare = false,
): ShownPaymentProvider | null => {
  const provider = forceSquare
    ? "square"
    : (settingsRead.paymentProvider ?? existing);
  return provider === null
    ? null
    : {
        configured: paymentProviderHasCredentials(provider),
        mode: paymentProviderMode(provider),
        provider,
      };
};

const hostEmailLabel = (): string => {
  const hostConfig = hostEmail.getHostConfig();
  if (!hostConfig) return "";
  const label = EMAIL_PROVIDER_LABELS[hostConfig.provider];
  return `Host ${label} (${hostConfig.fromAddress})`;
};

const loadEnabledFeatures = async () =>
  enabledFeaturesWithUsage(settingsRead.features, await getAdminFeatureUsage());

/** Gather base settings state, querying async data only for the active page. */
const getSettingsPageState = async (page: SettingsPageKey) => {
  const [superuser, enabledFeatures] = await Promise.all([
    page === "account" ? getSuperuserState() : Promise.resolve(NO_SUPERUSER),
    page === "features"
      ? loadEnabledFeatures()
      : Promise.resolve(settingsRead.features),
  ]);
  const existingPaymentProvider = existingPaymentProviderState();
  const tax = settingsRead.tax;
  const rejected =
    getFlashFormId() === settingsFormId("square") ? getSavedFormData() : null;
  const squareDraft = rejected && squareFields(rejected);
  return {
    /* jscpd:ignore-start -- flat settings page state projection */
    bookingFee: settingsRead.bookingFee,
    businessEmail: settingsRead.businessEmail,
    calendarFeedsEnabled: settingsRead.calendarFeedsEnabled,
    calendarFeedsGroupBy: settingsRead.calendarFeedsGroupBy,
    chobbleCreditInEmails: settingsRead.chobbleCreditInEmails,
    chobbleCreditOnSite: settingsRead.chobbleCreditOnSite,
    currency: settingsRead.currency,
    embedHosts: settingsRead.embedHosts,
    /* jscpd:ignore-end */
    enabledFeatures,
    expectedTax: serializeTaxPolicy(tax),
    headerImageUrl: settingsRead.headerImageUrl,
    paymentProvider: settingsRead.paymentProvider,
    paymentProviderRecoveryChoices: existingPaymentProvider.recoveryChoices,
    shownPaymentProvider: shownPaymentProvider(
      existingPaymentProvider.provider,
      squareDraft !== null,
    ),
    siteFooter: settingsRead.siteFooter,
    squareLocationId: settingsRead.square.locationId,
    squareSandboxDraft: squareDraft?.sandbox ?? null,
    squareWebhookConfigured: settingsRead.square.webhookSignatureKey !== "",
    storageEnabled: isStorageEnabled(),
    superuser,
    taxMode: tax.mode,
    taxRate: taxRatePercent(tax),
    termsAndConditions: settingsRead.terms,
    theme: settingsRead.theme,
    underlineLinks: settingsRead.underlineLinks,
    warehouseReservedReady: settingsRead.warehouseReservedReady,
    webhookUrl: getPaymentWebhookUrl(),
  };
};

/** Gather secondary settings state, fetching the CDN hostname only for Domains. */
const getAdvancedSettingsPageState = async (
  page: SettingsPageKey,
  subdomainPreview: string,
  subdomainPreviewFullDomain: string,
) => {
  const bunnyCdnConfigured = isBunnyCdnEnabled();
  const cdnResult =
    page === "domains" && bunnyCdnConfigured ? await getCdnHostname() : null;
  const existingPaymentProvider = existingPaymentProviderState();
  return {
    addressLookupApiKeyConfigured: settingsRead.addressLookup.hasKey,
    addressLookupProvider: settingsRead.addressLookup.provider,
    adminTemplates: settingsRead.email.templateSet("admin"),
    appleWalletConfigured: settingsRead.appleWallet.hasDbConfig,
    appleWalletPassTypeId: settingsRead.appleWallet.passTypeId,
    appleWalletTeamId: settingsRead.appleWallet.teamId,
    attendeeColumnOrder: settingsRead.attendeeColumnOrder,
    bunnyCdnEnabled: bunnyCdnConfigured,
    bunnyDnsEnabled: isBunnyDnsEnabled(),
    bunnyDnsSubdomainSuffix: getBunnyDnsSubdomainSuffix(),
    bunnySubdomain: settingsRead.bunnySubdomain,
    businessEmail: settingsRead.businessEmail,
    cdnHostname: cdnResult?.ok ? cdnResult.hostname : "",
    confirmationTemplates: settingsRead.email.templateSet("confirmation"),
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
    hostEmailLabel: hostEmailLabel(),
    hostGoogleWalletLabel: hostWalletLabel(
      settingsRead.googleWallet.hostConfig?.issuerId,
    ),
    listingColumnOrder: settingsRead.listingColumnOrder,
    paymentProviderRecoveryNeeded:
      existingPaymentProvider.recoveryChoices.length > 0,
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

const renderSettingsSubpage = async (
  session: AuthSession,
  request: Request,
  page: SettingsPageKey,
  emailTab?: SettingsEmailTab,
): Promise<Response> => {
  if (
    (page === "domains" && !isDomainsEnabled()) ||
    (page === "warehouse" && !settingsRead.features.warehouse)
  ) {
    return notFoundResponse();
  }
  const flash = applyFlash(request);
  const [subdomainPreview = "", subdomainPreviewFullDomain = ""] = flash.result
    ? flash.result.split("\n")
    : [];
  const [settings, advanced] = await Promise.all([
    getSettingsPageState(page),
    getAdvancedSettingsPageState(
      page,
      subdomainPreview,
      subdomainPreviewFullDomain,
    ),
  ]);
  return htmlResponse(
    adminSettingsPage(session, page, { advanced, settings }, emailTab),
  );
};

/** Handle GET /admin/settings — owner only. */
export const handleAdminSettingsGet: TypedRouteHandler<
  "GET /admin/settings"
> = (request) =>
  pageGuardRun("/admin/settings", request, (session) =>
    Promise.resolve(
      htmlResponse(adminSettingsIndexPage(session, settingsRead.theme)),
    ),
  );

/** Handle GET /admin/settings/<slug> — owner only. */
export const handleSettingsPageGet =
  (page: SettingsPageKey) =>
  (request: Request): Promise<Response> =>
    pageGuardRun(settingsPagePath(page), request, (session) =>
      renderSettingsSubpage(session, request, page),
    );

const handleEmailsTabGet =
  <Path extends typeof EMAILS_ADMIN_PATH | typeof EMAILS_CONFIRMATION_PATH>(
    path: Path,
    tab: SettingsEmailTab,
  ): TypedRouteHandler<`GET ${Path}`> =>
  (request) =>
    pageGuardRun(path, request, (session) =>
      renderSettingsSubpage(session, request, "emails", tab),
    );

/** Handle GET /admin/settings/emails/confirmation — owner only. */
export const handleEmailsConfirmationGet = handleEmailsTabGet(
  EMAILS_CONFIRMATION_PATH,
  "confirmation",
);

/** Handle GET /admin/settings/emails/admin — owner only. */
export const handleEmailsAdminGet = handleEmailsTabGet(
  EMAILS_ADMIN_PATH,
  "admin",
);
