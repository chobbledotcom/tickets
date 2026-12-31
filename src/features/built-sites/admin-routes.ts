import { mapValues } from "@std/collections/map-values";
import { logActivity } from "#db/activity-log.ts";
import { combinePageParts } from "#db/fill-together.ts";
import {
  defineAdminRoutes,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import { notFoundResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { t } from "#i18n";
import { isBuilderEnabled } from "#shared/config.ts";
import type { FormValues } from "#shared/forms/definition.ts";
import { qualifyingTierListingsPart } from "#shared/renewal-tier.ts";
import { listWithPart } from "#shared/rest/record-list.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { rotateRenewalToken } from "#shared/site/renewal.ts";
import { addMissingSiteSecrets } from "#shared/site/secrets.ts";
import { uptimeKumaMonitorService } from "#shared/uptime-kuma/monitors.ts";
import { getBuiltSiteForm } from "#templates/fields/admin.ts";
import { databaseKeyRoutes } from "./database-key.ts";
import { allBuiltSitesPart } from "./db.ts";
import { builtSiteFormPost } from "./form.ts";
import { inBuiltSitesOrder, readBuiltSitesSort } from "./list.ts";
import { builtSitePage } from "./page.tsx";
import { answerRenewalPush } from "./push.ts";
import { builtSiteRecord } from "./record.ts";
import {
  handleBumpDeadline,
  handleOverrideDeadline,
  handleProvisionRenewal,
  handleReSyncDeadline,
} from "./renewal-actions.ts";
import { isProvisioned, isReservedRenewal } from "./renewal-helpers.ts";
import { provisionSiteScheduler, type SchedulerFault } from "./scheduler.ts";
import { handleSaveSiteSupportMessage } from "./support-message.ts";
import { answerTab, refuseTab } from "./tab.ts";
import {
  adminBuiltSiteDeletePage,
  adminBuiltSitesPage,
  builtSitePages,
} from "./templates.tsx";
import {
  type BuiltSiteFormInput,
  isUpdateTier,
  providerOrBunny,
} from "./types.ts";

/**
 * `updates` is carried only when the form submitted a recognised channel. An
 * edit that omits the field — a stale form, or an automation posting the
 * older field set — leaves the stored channel untouched. It never silently
 * resets the channel. On create, the table layer applies DEFAULT_UPDATE_TIER
 * for the absent key.
 */
type BuiltSiteFormValues = FormValues<typeof getBuiltSiteForm>;

const extractBuiltSiteInput = (
  values: BuiltSiteFormValues,
): BuiltSiteFormInput => {
  // validateForm always sets the select's value (a string, "" when omitted), so
  // no nullish fallback is needed — a non-tier string just is not carried
  // below.
  const updates = values.updates;
  const hostingProvider = providerOrBunny(values.hostingProvider, "deno");
  const dbProvider = providerOrBunny(values.dbProvider, "turso");
  return {
    assignable: values.assignable === "1",
    dbProvider,
    dbToken: values.dbToken,
    dbUrl: values.dbUrl,
    hostingId: values.hostingId,
    hostingProvider,
    name: values.name,
    siteUrl: values.siteUrl,
    ...(updates !== null && isUpdateTier(updates) ? { updates } : {}),
  };
};

const pages = recordPages(builtSiteRecord, {
  form: getBuiltSiteForm(),
  renderDelete: adminBuiltSiteDeletePage,
  renderEditError: builtSitePage.renderEditError,
  renderList: listWithPart(
    () =>
      combinePageParts({
        sites: allBuiltSitesPart(),
        tierListings: qualifyingTierListingsPart(),
      }),
    ({ sites, tierListings }, session, success, request) => {
      const sortOrder = readBuiltSitesSort(new URL(request.url).searchParams);
      return adminBuiltSitesPage(
        inBuiltSitesOrder(sortOrder)(sites),
        session,
        success,
        tierListings,
        sortOrder,
      );
    },
  ),
  renderNew: builtSitePages.newPage,
  toInput: extractBuiltSiteInput,
});

const SCHEDULER_FAULT_KEYS: Record<SchedulerFault["code"], string> = {
  already_set: "built_sites.scheduler_already_set",
  not_accepted: "built_sites.scheduler_not_accepted",
  not_verified: "built_sites.scheduler_not_verified",
};

const handleProvisionSiteScheduler = builtSiteFormPost(async (site) => {
  const result = await provisionSiteScheduler(site.id);
  if (!result.ok) {
    const { error } = result;
    return refuseTab(
      "maintenance",
      site.id,
      typeof error === "string" ? error : t(SCHEDULER_FAULT_KEYS[error.code]),
    );
  }
  return answerTab(
    "maintenance",
    site.id,
    result,
    t("built_sites.maintenance_provisioned"),
  );
});

const handleAddUptimeMonitor = builtSiteFormPost(
  async (site, _session, _form, _request) => {
    // single-assignment-ignore: service call, not set mutation
    const result = await uptimeKumaMonitorService.add(site);
    if (result.ok && result.value.created) {
      await logActivity(`Added Uptime Kuma monitor for '${site.name}'`);
    }
    return answerTab(
      "maintenance",
      site.id,
      result,
      t(
        result.ok && result.value.created
          ? "built_sites.kuma_added"
          : "built_sites.kuma_already_exists",
      ),
    );
  },
);

const handleRotateToken = builtSiteFormPost(
  async (site, _session, _form, _request) => {
    // Rotation runs only on a fully confirmed provisioning. An empty
    // read-only deadline marks a reserved-but-unconfirmed token. The
    // assignment recovery can be re-pushing such a token, and rotating then
    // races it.
    if (!isProvisioned(site) || isReservedRenewal(site)) {
      return refuseTab(
        "renewal",
        site.id,
        t("built_sites.renewal_not_provisioned"),
      );
    }
    const pushed = await rotateRenewalToken(
      site,
      "Rotate token push failed for site ",
    );
    return answerRenewalPush(site, pushed, {
      activity: `Rotated renewal token for '${site.name}'`,
      failure: t("built_sites.token_push_failed"),
      success: t("built_sites.token_rotated"),
    });
  },
);

/**
 * Backfills the secrets we copy to freshly built sites onto an existing site.
 * The handler re-verifies the live secrets first, then sets only the ones
 * still missing. An existing secret is never overwritten: someone changed it
 * for a reason.
 */
const handleAddSecrets = builtSiteFormPost(
  async (site, _session, form, _request) => {
    const result = await addMissingSiteSecrets(
      site,
      form.getFlag("confirmPairSecrets"),
    );
    if (!result.ok) {
      return refuseTab(
        "secrets",
        site.id,
        t("built_sites.secrets_failed", { error: result.error }),
      );
    }
    if (result.added.length === 0) {
      return answerTab(
        "secrets",
        site.id,
        result,
        t("built_sites.no_missing_secrets"),
      );
    }
    const summary = `${result.added.length} missing secret(s): ${result.added.join(
      ", ",
    )}`;
    await logActivity(`Set ${summary} on '${site.name}'`);
    return answerTab(
      "secrets",
      site.id,
      result,
      t("built_sites.secrets_set", { summary }),
    );
  },
);

/** The whole built-sites section is hidden from the nav when CAN_BUILD_SITES
 * is off, so its routes must not be reachable either. We never serve a page
 * for a disabled feature. Wrapping the route map keeps that gate in one place
 * instead of a repeated check at the top of every handler. */
const builderOnly =
  (handler: RouteHandlerFn): RouteHandlerFn =>
  (request, params) =>
    isBuilderEnabled() ? handler(request, params) : notFoundResponse();

const gateOnBuilder = <Key extends string>(
  routes: Record<Key, (...args: never[]) => unknown>,
): Record<Key, RouteHandlerFn> =>
  mapValues(routes, (handler) => builderOnly(handler as RouteHandlerFn));

/** The Renewal tab writes: the deadline and the renewal token. */
const renewalRoutes = {
  "POST /admin/built-sites/:id/bump-deadline": handleBumpDeadline,
  "POST /admin/built-sites/:id/override-deadline": handleOverrideDeadline,
  "POST /admin/built-sites/:id/provision-renewal": handleProvisionRenewal,
  "POST /admin/built-sites/:id/re-sync-deadline": handleReSyncDeadline,
  "POST /admin/built-sites/:id/rotate-renewal-token": handleRotateToken,
};

/** Built site routes (all gated on CAN_BUILD_SITES via gateOnBuilder). */
export const adminHandlers = gateOnBuilder(
  defineAdminRoutes({
    ...recordRoutes(builtSiteRecord, pages, builtSitePage),
    "POST /admin/built-sites/:id/add-secrets": handleAddSecrets,
    "POST /admin/built-sites/:id/add-uptime-monitor": handleAddUptimeMonitor,
    "POST /admin/built-sites/:id/provision-scheduler":
      handleProvisionSiteScheduler,
    ...renewalRoutes,
    "POST /admin/built-sites/:id/support-message": handleSaveSiteSupportMessage,
    ...databaseKeyRoutes,
  }),
);
