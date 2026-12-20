import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { createActionHandler } from "#routes/admin/actions.ts";
import {
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
  summarySection,
} from "#routes/admin/entity-pages.ts";
import {
  defineAdminRoutes,
  entityTabRoutes,
} from "#routes/admin/route-tables.ts";
import { type AuthSession, pageGuardFor } from "#routes/auth.ts";
import { errorRedirect, htmlResponse } from "#routes/response.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { apiDocs } from "#shared/admin-api-example.ts";
import { adminDestinationAt, adminPattern } from "#shared/admin-surface.ts";
import { getFlash } from "#shared/flash-context.ts";
import { type ApiKeyDisplay, apiKeyRecord } from "#shared/records/api-keys.ts";
import { writeAccessFor } from "#shared/records/write-access.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  adminApiDocsPage,
  adminApiKeyDeletePage,
  adminApiKeysPage,
  apiKeySummaryRows,
} from "#templates/admin/api-keys.tsx";

/**
 * Handle POST /admin/api-keys (create new API key)
 */
const handleApiKeysPost: TypedRouteHandler<"POST /admin/api-keys"> =
  createActionHandler<AuthSession, string>({
    execute: async (session, form) => {
      if (!session.wrappedDataKey) {
        return errorRedirect(
          "/admin/api-keys",
          t("api_keys.session_key_unavailable"),
          undefined,
          403,
        );
      }
      const verdict = await apiKeyRecord.create(
        { name: form.getString("name") },
        undefined,
        { session },
      );
      if (verdict.kind === "refused")
        return errorRedirect("/admin/api-keys", verdict.message);
      return verdict.row.secret;
    },
    message: (_session, _form, apiKey) => `API key created\n${apiKey}`,
    pattern: "/admin/api-keys",
    redactedSecret: (_session, _form, apiKey) => apiKey,
    successRedirect: "/admin/api-keys",
  });

/** The owner-only API key summary and actions page. */
const apiKeyPage: EntityPage<ApiKeyDisplay> = defineEntityPage({
  destination: "apiKey",
  load: async (id, session) =>
    (await apiKeyRecord.getAll({ session })).find((key) => key.id === id) ??
    null,
  navRoute: "apiKeys",
  tabs: [
    overviewTab([
      summarySection((apiKey) => Promise.resolve(apiKeySummaryRows(apiKey))),
    ]),
    deleteActionTab("api_keys.delete.submit", "apiKeyDelete"),
  ],
  titleOf: (apiKey) => apiKey.name,
});

/**
 * Handle GET /admin/api-keys/docs — API documentation page
 */
const handleApiDocsGet: TypedRouteHandler<"GET /admin/api-keys/docs"> = (
  request,
) =>
  pageGuardFor(adminDestinationAt("/admin/api-keys/docs"))(
    request,
    (session) => {
      const docs = apiDocs({
        access: writeAccessFor(session.adminLevel),
        features: settingsRead.features,
      });
      return htmlResponse(adminApiDocsPage(session, docs.public, docs.admin));
    },
  );

/** The API key page routes, bound from the API key record's declaration. */
const pages = recordPages(apiKeyRecord, {
  renderDelete: adminApiKeyDeletePage,
  renderList: (keys, session, flashSuccess) => {
    // The API key is embedded in the flash success message after a newline.
    const flash = flashSuccess ?? "";
    const newLineIdx = flash.indexOf("\n");
    const success = newLineIdx >= 0 ? flash.slice(0, newLineIdx) : flashSuccess;
    const newKey = newLineIdx >= 0 ? flash.slice(newLineIdx + 1) : undefined;
    return adminApiKeysPage(keys, session, {
      error: getFlash().error,
      newKey,
      success,
    });
  },
});

export const adminHandlers = defineAdminRoutes({
  ...entityTabRoutes(adminPattern("apiKey"), apiKeyPage),
  ...pages,
  "GET /admin/api-keys/docs": handleApiDocsGet,
  "POST /admin/api-keys": handleApiKeysPost,
});
