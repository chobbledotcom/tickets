import { settingsRead } from "#db/settings/read.ts";
import { createActionHandler } from "#features/admin/actions.ts";
import {
  defineEntityPage,
  deleteActionTab,
  type EntityPage,
  overviewTab,
  summarySection,
} from "#features/admin/entity-pages.ts";
import {
  defineAdminRoutes,
  entityTabRoutes,
} from "#features/admin/route-tables.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { htmlResponse } from "#features/http/response.ts";
import { pageGuardRun } from "#features/http/route-gates.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { apiDocs } from "#shared/admin-api-example/index.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { getFlash } from "#shared/flash/context.ts";
import { writeAccessFor } from "#shared/records/write-access.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { apiKeyDisplayPart } from "./db.ts";
import { type ApiKeyDisplay, apiKeyRecord } from "./record.ts";
import {
  adminApiDocsPage,
  adminApiKeyDeletePage,
  adminApiKeysPage,
  apiKeySummaryRows,
} from "./templates.tsx";

/**
 * Handle POST /admin/api-keys (create new API key)
 */
const handleApiKeysPost: TypedRouteHandler<"POST /admin/api-keys"> =
  createActionHandler<AuthSession, string>({
    execute: async (session, form) => {
      const verdict = await apiKeyRecord.create(
        { name: form.getString("name") },
        undefined,
        { session },
      );
      if (verdict.kind === "refused") throw new Error(verdict.message);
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
  entityPart: (id, ctx) => apiKeyDisplayPart(id, ctx.session.userId),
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
  pageGuardRun("/admin/api-keys/docs", request, (session) => {
    const docs = apiDocs({
      access: writeAccessFor(session.adminLevel),
      features: settingsRead.features,
    });
    return htmlResponse(adminApiDocsPage(session, docs.public, docs.admin));
  });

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
