/**
 * Admin settings route map — combines the flat owner-only settings pages with
 * the POST handlers declared in `#shared/settings/endpoints.ts`.
 */

import { settingsRead } from "#db/settings/read.ts";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import {
  handleCustomDomainPost,
  handleCustomDomainValidatePost,
  handleHostSubdomainPost,
} from "#routes/admin/settings/domains.ts";
import {
  handleEmailPost,
  handleEmailTestPost,
} from "#routes/admin/settings/email.ts";
import { handleEmailTemplatePost } from "#routes/admin/settings/email-templates.ts";
import {
  handleFeatureGet,
  handleFeaturePost,
} from "#routes/admin/settings/features.ts";
import { settingsFormRoute } from "#routes/admin/settings/form-savers.ts";
import {
  handlePaymentProviderPost,
  handlePaymentProviderRecoveryPost,
  handleResetDatabasePost,
} from "#routes/admin/settings/general.ts";
import {
  handleHeaderImageDeletePost,
  handleHeaderImagePost,
} from "#routes/admin/settings/header-image.ts";
import {
  handleListingDefaultsGet,
  handleListingDefaultsPost,
} from "#routes/admin/settings/listing-defaults.ts";
import { handleLogisticsRunSheetPost } from "#routes/admin/settings/logistics-run-sheet.ts";
import {
  handleAdminSettingsGet,
  handleEmailsAdminGet,
  handleEmailsConfirmationGet,
  handleSettingsPageGet,
} from "#routes/admin/settings/page.ts";
import { handleAdminSettingsPost } from "#routes/admin/settings/password.ts";
import {
  handleAdminSquareWebhookPost,
  squareRoutes,
} from "#routes/admin/settings/square.ts";
import { stripeRoutes } from "#routes/admin/settings/stripe.ts";
import { sumupRoutes } from "#routes/admin/settings/sumup.ts";
import { handleSuperuserPost } from "#routes/admin/settings/superuser.ts";
import { notFoundResponse } from "#routes/response.ts";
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
import {
  SETTINGS_PAGE_KEYS,
  type SettingsPageKey,
  type SettingsPagePath,
  settingsPagePath,
} from "#shared/settings/pages.ts";

const warehouseSettingsPost: RequestRoute = (request) =>
  settingsRead.features.warehouse
    ? settingsFormRoute("warehouse")(request)
    : notFoundResponse();

/** The request handler of every settings endpoint. The map is exhaustive: a
 *  new endpoint fails to compile until its handler is here. */
const ENDPOINT_HANDLERS: {
  readonly [Name in SettingsEndpointName]: RequestRoute;
} = {
  ...(Object.fromEntries(
    SETTINGS_FORM_DEFINITIONS.map((definition) => [
      definition.name,
      definition.name === "warehouse"
        ? warehouseSettingsPost
        : settingsFormRoute(definition.name),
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

type SettingsPageRoutes = {
  [Key in SettingsPageKey as `GET ${SettingsPagePath<Key>}`]: RequestRoute;
};

const settingsEndpointRoutes = Object.fromEntries(
  SETTINGS_ENDPOINT_NAMES.map((name) => [
    `POST ${settingsEndpointPath(name)}`,
    ENDPOINT_HANDLERS[name],
  ]),
) as SettingsEndpointRoutes;

const settingsPageRoutes = Object.fromEntries(
  SETTINGS_PAGE_KEYS.map((key) => [
    `GET ${settingsPagePath(key)}`,
    handleSettingsPageGet(key),
  ]),
) as SettingsPageRoutes;

/** Settings routes. */
export const adminHandlers = defineAdminRoutes({
  ...settingsEndpointRoutes,
  ...settingsPageRoutes,
  "GET /admin/features/:slug": handleFeatureGet,
  "GET /admin/listing-defaults": handleListingDefaultsGet,
  "GET /admin/settings": handleAdminSettingsGet,
  "GET /admin/settings/emails/admin": handleEmailsAdminGet,
  "GET /admin/settings/emails/confirmation": handleEmailsConfirmationGet,
  "POST /admin/features/:slug": handleFeaturePost,
  "POST /admin/listing-defaults": handleListingDefaultsPost,
  "POST /admin/settings": handleAdminSettingsPost,
});
