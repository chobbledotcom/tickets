/**
 * Admin settings route map — combines the flat owner-only settings pages with
 * the POST handlers declared in `#shared/settings/endpoints.ts`.
 */

import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import {
  handleCustomDomainPost,
  handleCustomDomainValidatePost,
  handleHostSubdomainPost,
} from "#features/admin/settings/domains.ts";
import {
  handleEmailPost,
  handleEmailTestPost,
} from "#features/admin/settings/email.ts";
import {
  handleFeatureGet,
  handleFeaturePost,
} from "#features/admin/settings/features.ts";
import { settingsFormRoute } from "#features/admin/settings/form-savers.ts";
import {
  handlePaymentProviderRecoveryPost,
  handleResetDatabasePost,
} from "#features/admin/settings/general.ts";
import {
  handleHeaderImageDeletePost,
  handleHeaderImagePost,
} from "#features/admin/settings/header-image.ts";
import {
  handleListingDefaultsGet,
  handleListingDefaultsPost,
} from "#features/admin/settings/listing-defaults.ts";
import {
  handleAdminSettingsGet,
  handleEmailsAdminGet,
  handleEmailsConfirmationGet,
  handleSettingsPageGet,
} from "#features/admin/settings/page.ts";
import { handleAdminSettingsPost } from "#features/admin/settings/password.ts";
import {
  handleAdminSquareWebhookPost,
  squareRoutes,
} from "#features/admin/settings/square.ts";
import { stripeRoutes } from "#features/admin/settings/stripe.ts";
import { sumupRoutes } from "#features/admin/settings/sumup.ts";
import { handleSuperuserPost } from "#features/admin/settings/superuser.ts";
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

/** The request handler of every settings endpoint. The map is exhaustive: a
 *  new endpoint fails to compile until its handler is here. */
const ENDPOINT_HANDLERS: {
  readonly [Name in SettingsEndpointName]: RequestRoute;
} = {
  ...(Object.fromEntries(
    SETTINGS_FORM_DEFINITIONS.map((definition) => [
      definition.name,
      settingsFormRoute(definition.name),
    ]),
  ) as Record<SettingsFormName, RequestRoute>),
  customDomain: handleCustomDomainPost,
  customDomainValidate: handleCustomDomainValidatePost,
  email: handleEmailPost,
  emailTest: handleEmailTestPost,
  headerImage: handleHeaderImagePost,
  headerImageDelete: handleHeaderImageDeletePost,
  hostSubdomain: handleHostSubdomainPost,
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
