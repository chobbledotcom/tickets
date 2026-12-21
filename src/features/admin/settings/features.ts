import { logActivity } from "#db/activity-log.ts";
import {
  getAdminFeatureUsage,
  setAdminFeatureEnabled,
} from "#db/admin-features.ts";
import { settingsRead } from "#db/settings/read.ts";
import { warehouseBlockingOrders } from "#db/stock/reservation-orders.ts";
import { t } from "#i18n";
import { pageGuardFor, withAuth } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import {
  errorRedirect,
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import {
  type AdminFeatureDefinition,
  enabledFeaturesWithUsage,
  featureBySlug,
} from "#shared/admin-features.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  adminFeaturePage,
  featureInUseHelp,
} from "#templates/admin/settings/features.tsx";

const withAdminFeature = (
  slug: string,
  use: (feature: AdminFeatureDefinition) => Promise<Response>,
): Promise<Response> => {
  const feature = featureBySlug(slug);
  return feature ? use(feature) : Promise.resolve(notFoundResponse());
};

/** Validate and save one feature choice from its detail form. */
const saveFeatureChoice = async (
  feature: AdminFeatureDefinition,
  form: FormParams,
): Promise<Response> => {
  const path = `/admin/features/${feature.slug}`;
  const enabled = form.getString("enabled") === "true";
  if (
    (!enabled && (await getAdminFeatureUsage())[feature.key]) ||
    !(await setAdminFeatureEnabled(feature.key, enabled))
  ) {
    return errorRedirect(path, featureInUseHelp(feature));
  }
  const message = t(
    enabled ? "features.enabled_success" : "features.disabled_success",
    { feature: t(feature.labelKey) },
  );
  await logActivity(message);
  return redirect(path, message, true);
};

export const handleFeatureGet: TypedRouteHandler<
  "GET /admin/features/:slug"
> = (request, { slug }) =>
  pageGuardFor(adminDestinationAt("/admin/features/:slug"))(
    request,
    (session) =>
      withAdminFeature(slug, async (feature) => {
        const usage = await getAdminFeatureUsage();
        const enabled = enabledFeaturesWithUsage(settingsRead.features, usage)[
          feature.key
        ];
        const flash = applyFlash(request);
        return htmlResponse(
          adminFeaturePage({
            enabled,
            error: flash.error,
            feature,
            inUse: usage[feature.key],
            session,
            success: flash.success,
            theme: settingsRead.theme,
            warehouse:
              feature.key === "warehouse" &&
              settingsRead.features.warehouse &&
              usage.warehouse
                ? await warehouseBlockingOrders()
                : null,
          }),
        );
      }),
  );

export const handleFeaturePost: TypedRouteHandler<
  "POST /admin/features/:slug"
> = (request, { slug }) =>
  withAuth(request, formPolicyAt("/admin/features/:slug"), (_session, form) =>
    withAdminFeature(slug, (feature) => saveFeatureChoice(feature, form)),
  );
