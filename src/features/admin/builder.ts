import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin builder routes — create new Tickets instances via Bunny API
 * Owner-only access, gated behind CAN_BUILD_SITES=true env var
 */

import { logActivity } from "#db/activity-log.ts";
import { providerOrBunny } from "#db/built-sites/types.ts";
import { builtSites, updateBuiltSite } from "#db/built-sites.ts";
import { settings } from "#db/settings.ts";
import { lazyRef } from "#fp";
import { t } from "#i18n";
import { formPolicyFor } from "#routes/auth.ts";
import { adminRedirect, notFoundResponse } from "#routes/response.ts";
import { authPageAt } from "#routes/route-gates.ts";
import { adminDestinationAt, adminPattern } from "#shared/admin-surface.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { builderApi } from "#shared/builder.ts";
import {
  isBuilderEnabled,
  isBunnyDbEnabled,
  isDenoDeployEnabled,
  isTursoEnabled,
} from "#shared/config.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import { retainPreparedSite } from "#shared/site-build.ts";
import {
  adminBuilderPage,
  type BuiltSiteDisplay,
} from "#templates/admin/builder.tsx";
import { builderForm } from "#templates/fields/builder.ts";

/** Convert built sites to display format */
const toDisplay = (
  sites: Awaited<ReturnType<typeof builtSites.getAll>>,
): BuiltSiteDisplay[] =>
  sites.map((s) => ({
    created: new Date(s.created).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }),
    name: s.name,
    siteUrl: s.siteUrl,
  }));

const renderBuilderPage = authPageAt("/admin/builder")(
  async (session, _request, flash) =>
    adminBuilderPage(
      session,
      toDisplay(await builtSites.getAll()),
      flash.error,
      flash.success,
    ),
);

/** GET /admin/builder — show builder form and built sites list */
const handleBuilderGet = (request: Request): Promise<Response> =>
  isBuilderEnabled()
    ? renderBuilderPage(request)
    : Promise.resolve(notFoundResponse());

const dbProviderConfigError = (
  providerVal: string | null | undefined,
  dbUrl: string | null | undefined,
): string | null => {
  if (providerVal === "bunny" && !isBunnyDbEnabled())
    return "Bunny database is not configured";
  if (providerVal === "turso" && !isTursoEnabled())
    return "Turso is not configured";
  if (providerVal === "manual" && !dbUrl)
    return "Database URL is required when using manual provider";
  return null;
};

const builderPost = createAuthedFormRoute({
  auth: formPolicyFor(adminDestinationAt("/admin/builder")),
  errorRedirect: adminPattern("builder"),
  form: builderForm,
  onValid: async ({ form, values }) => {
    if (values.dbUrl) {
      const dbTest = await builderApi.testDbConnection(
        values.dbUrl,
        values.dbToken,
      );
      if (!dbTest.ok) {
        return adminRedirect(
          "builder",
          {},
          t("builder.db_connection_failed", { error: dbTest.error }),
          false,
          { status: 502 },
        );
      }
    }

    const hostingProvider = providerOrBunny(values.hostingProvider, "deno");

    if (hostingProvider === "deno" && !isDenoDeployEnabled()) {
      return adminRedirect(
        "builder",
        {},
        t("builder.deno_deploy_not_configured"),
        false,
        { status: 503 },
      );
    }

    const dbProviderVal = values.dbProvider;
    const dbProvider = providerOrBunny(dbProviderVal, "turso");

    const dbError = dbProviderConfigError(dbProviderVal, values.dbUrl);
    if (dbError)
      return adminRedirect("builder", {}, dbError, false, {
        status: dbProviderVal === "manual" ? 422 : 503,
      });

    const [getRetainedSiteId, setRetainedSiteId] = lazyRef<number | null>(
      () => null,
    );
    const assignable = form.getFlag("assignable");
    const result = await settings.withCurrentTask("builder", () =>
      builderApi.buildSite(
        {
          ...(dbProviderVal === "manual" ? {} : { dbProvider }),
          dbToken: values.dbToken,
          dbUrl: values.dbUrl,
          hostingProvider,
          siteName: values.siteName,
        },
        async (prepared) => {
          const row = await retainPreparedSite(values.siteName, prepared);
          setRetainedSiteId(row.id);
          return row.id;
        },
      ),
    );

    if (!result.ok)
      return adminRedirect("builder", {}, result.error, false, { status: 409 });

    const buildResult = result.value;
    if (!buildResult.ok)
      return adminRedirect("builder", {}, buildResult.error, false, {
        status: 502,
      });

    const retainedSiteId = getRetainedSiteId();
    if (retainedSiteId === null) {
      throw new Error("Built site was published before it was retained");
    }
    if (assignable) {
      await updateBuiltSite(retainedSiteId, () => ({ assignable: true }));
    }
    await logActivity(`Built new site: ${values.siteName}`);

    return adminRedirect(
      "builder",
      {},
      t("builder.site_created", {
        name: values.siteName,
        url: siteBaseUrl(buildResult.defaultHostname),
      }),
      true,
    );
  },
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/builder": handleBuilderGet,
  "POST /admin/builder": (r: Request) =>
    isBuilderEnabled() ? builderPost(r, {}) : notFoundResponse(),
});
