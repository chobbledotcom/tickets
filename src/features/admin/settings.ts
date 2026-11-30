import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
/**
 * Admin settings route map - aggregates the owner-only settings handlers
 * from the per-feature settings-*.ts modules into a single route table.
 */

import { handleAddressLookupPost } from "#routes/admin/settings-address-lookup.ts";
import {
  handleCustomDomainPost,
  handleCustomDomainValidatePost,
  handleHostSubdomainPost,
} from "#routes/admin/settings-domains.ts";
import {
  handleEmailPost,
  handleEmailTestPost,
} from "#routes/admin/settings-email.ts";
import { handleEmailTemplatePost } from "#routes/admin/settings-email-templates.ts";
import {
  handleFeatureGet,
  handleFeaturePost,
} from "#routes/admin/settings-features.ts";
import {
  handleAttendeeColumnOrderPost,
  handleBookingFeePost,
  handleBusinessEmailPost,
  handleCalendarFeedsPost,
  handleCustomCssPost,
  handleDashboardTypePost,
  handleEmbedHostsPost,
  handleExternalOrderPost,
  handleListingColumnOrderPost,
  handleListingModePost,
  handlePaymentProviderPost,
  handlePaymentProviderRecoveryPost,
  handleResetDatabasePost,
  handleShowPublicApiPost,
  handleSiteFooterPost,
  handleTermsPost,
  handleThemePost,
} from "#routes/admin/settings-general.ts";
import {
  handleHeaderImageDeletePost,
  handleHeaderImagePost,
} from "#routes/admin/settings-header-image.ts";
import {
  handleListingDefaultsGet,
  handleListingDefaultsPost,
} from "#routes/admin/settings-listing-defaults.ts";
import { handleLogisticsRunSheetPost } from "#routes/admin/settings-logistics-run-sheet.ts";
import {
  handleAdminSettingsAdvancedGet,
  handleAdminSettingsGet,
} from "#routes/admin/settings-page.ts";
import { handleAdminSettingsPost } from "#routes/admin/settings-password.ts";
import { handleSmsGatewayPost } from "#routes/admin/settings-sms.ts";
import {
  handleAdminSquareWebhookPost,
  squareRoutes,
} from "#routes/admin/settings-square.ts";
import { stripeRoutes } from "#routes/admin/settings-stripe.ts";
import { sumupRoutes } from "#routes/admin/settings-sumup.ts";
import { handleSuperuserPost } from "#routes/admin/settings-superuser.ts";
import { handleTaxPost } from "#routes/admin/settings-tax.ts";
import {
  handleAppleWalletPost,
  handleGoogleWalletPost,
} from "#routes/admin/settings-wallets.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import {
  SETTINGS_ENDPOINT_NAMES,
  type SettingsEndpointName,
  type SettingsEndpointPath,
  settingsEndpointPath,
} from "#shared/settings/endpoints.ts";
import {
  SETTINGS_FORM_DEFINITIONS,
  type SettingsFormName,
} from "#shared/settings/forms.ts";

/** The request handler that saves one settings form. The switch is exhaustive:
 *  without a `default`, a new form fails to compile until it returns here. */
const formHandler = (name: SettingsFormName): RequestRoute => {
  switch (name) {
    case "addressLookup":
      return handleAddressLookupPost;
    case "appleWallet":
      return handleAppleWalletPost;
    case "attendeeColumnOrder":
      return handleAttendeeColumnOrderPost;
    case "bookingFee":
      return handleBookingFeePost;
    case "businessEmail":
      return handleBusinessEmailPost;
    case "calendarFeeds":
      return handleCalendarFeedsPost;
    case "customCss":
      return handleCustomCssPost;
    case "dashboardType":
      return handleDashboardTypePost;
    case "embedHosts":
      return handleEmbedHostsPost;
    case "externalOrder":
      return handleExternalOrderPost;
    case "googleWallet":
      return handleGoogleWalletPost;
    case "listingColumnOrder":
      return handleListingColumnOrderPost;
    case "listingMode":
      return handleListingModePost;
    case "showPublicApi":
      return handleShowPublicApiPost;
    case "siteFooter":
      return handleSiteFooterPost;
    case "smsGateway":
      return handleSmsGatewayPost;
    case "tax":
      return handleTaxPost;
    case "terms":
      return handleTermsPost;
    case "theme":
      return handleThemePost;
  }
};

/** The request handler of every settings endpoint. The map is exhaustive: a
 *  new endpoint fails to compile until its handler is here. */
const ENDPOINT_HANDLERS: {
  readonly [Name in SettingsEndpointName]: RequestRoute;
} = {
  ...(Object.fromEntries(
    SETTINGS_FORM_DEFINITIONS.map((definition) => [
      definition.name,
      formHandler(definition.name),
    ]),
  ) as Record<SettingsFormName, RequestRoute>),
  customDomain: handleCustomDomainPost,
  customDomainValidate: handleCustomDomainValidatePost,
  email: handleEmailPost,
  emailTemplatesAdmin: handleEmailTemplatePost("admin"),
  emailTemplatesConfirmation: handleEmailTemplatePost("confirmation"),
  emailTest: handleEmailTestPost,
  headerImage: handleHeaderImagePost,
  headerImageDelete: handleHeaderImageDeletePost,
  hostSubdomain: handleHostSubdomainPost,
  logisticsRunSheet: handleLogisticsRunSheetPost,
  paymentProvider: handlePaymentProviderPost,
  paymentProviderRecovery: handlePaymentProviderRecoveryPost,
  resetDatabase: handleResetDatabasePost,
  square: squareRoutes.save,
  squareTest: squareRoutes.test,
  squareWebhook: handleAdminSquareWebhookPost,
  stripe: stripeRoutes.save,
  stripeTest: stripeRoutes.test,
  sumup: sumupRoutes.save,
  sumupTest: sumupRoutes.test,
  superuser: handleSuperuserPost,
};

type SettingsEndpointRoutes = {
  [Name in SettingsEndpointName as `POST ${SettingsEndpointPath<Name>}`]: RequestRoute;
};

/** The POST route of every settings endpoint, from the endpoint table. */
const settingsEndpointRoutes = Object.fromEntries(
  SETTINGS_ENDPOINT_NAMES.map((name) => [
    `POST ${settingsEndpointPath(name)}`,
    ENDPOINT_HANDLERS[name],
  ]),
) as SettingsEndpointRoutes;

/** Settings routes */
export const adminHandlers = defineAdminRoutes({
  ...settingsEndpointRoutes,
  "GET /admin/features/:slug": handleFeatureGet,
  "GET /admin/listing-defaults": handleListingDefaultsGet,
  "GET /admin/settings": handleAdminSettingsGet,
  "GET /admin/settings-advanced": handleAdminSettingsAdvancedGet,
  "POST /admin/features/:slug": handleFeaturePost,
  "POST /admin/listing-defaults": handleListingDefaultsPost,
  "POST /admin/settings": handleAdminSettingsPost,
});
