/**
 * Demo reset routes - allows unauthenticated users to reset the database in demo mode.
 * Access is strictly restricted to demo mode (DEMO_MODE=true).
 */

import { getAllImages } from "#db/images.ts";
import { getAllListings } from "#db/listings/records.ts";
import { resetDatabase } from "#db/migrations.ts";
import { t } from "#i18n";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { createFormRoute, publicFormPage } from "#shared/app-forms.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { isDemoMode } from "#shared/demo/mode.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { featureGate, type ResponseHandler } from "#shared/response-steps.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import {
  deleteAllImageStorageFiles,
  deleteAllListingAttachmentFiles,
} from "#shared/storage-cleanup.ts";

import {
  demoResetPage,
  RESET_DATABASE_PHRASE,
  RESET_PHRASE_MISMATCH_ERROR,
} from "#templates/admin/settings/database-reset.tsx";

/** Guard: require demo mode, else 404 */
const withDemoResetAccess = featureGate(isDemoMode, notFoundResponse);

/** Form schema for database reset confirmation */
export const getResetDatabaseForm = defineFieldsForm(
  () =>
    [
      {
        autocomplete: "off",
        label: t("settings.advanced.database_reset.confirm_label"),
        name: "confirmPhrase",
        type: "text",
      },
    ] as const,
  ({ confirmPhrase }) =>
    confirmPhrase === RESET_DATABASE_PHRASE
      ? null
      : RESET_PHRASE_MISMATCH_ERROR,
);

/** Wrap a demo-reset handler behind the demo-mode gate (else 404). */
const demoResetRoute =
  (
    handle: ResponseHandler<[request: Request]>,
  ): ResponseHandler<[request: Request]> =>
  (request) =>
    withDemoResetAccess(() => handle(request));

/** Handle GET /demo/reset - show reset confirmation page */
const handleDemoResetGet = demoResetRoute((request) =>
  publicFormPage(request, demoResetPage),
);

export const deleteStorageAndResetDatabase = async (): Promise<void> => {
  if (isStorageEnabled()) {
    await deleteAllListingAttachmentFiles(await getAllListings());
    await deleteAllImageStorageFiles(await getAllImages());
  }
  await resetDatabase();
};

const resetRoute = createFormRoute({
  errorRedirect: "/demo/reset",
  form: getResetDatabaseForm,
  onValid: async () => {
    await deleteStorageAndResetDatabase();
    return redirect("/setup/", t("success.database_reset"), true, {
      cookie: clearSessionCookie(),
    });
  },
});

/** Handle POST /demo/reset - reset the database */
const handleDemoResetPost = demoResetRoute(resetRoute);

/** Demo reset routes */
export const demoResetRoutes = defineRoutes({
  "GET /demo/reset": handleDemoResetGet,
  "POST /demo/reset": handleDemoResetPost,
});

export const routeDatabaseReset = createRouter(demoResetRoutes);
