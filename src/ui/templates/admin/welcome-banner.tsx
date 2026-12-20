// effects: pure
/**
 * The new-owner welcome message on the dashboard: the first steps, one per
 * line, each a link to its page, until the owner dismisses it.
 */

import { t } from "#i18n";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminStaticDestinationId } from "#shared/admin-surface/ids.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ItemList } from "#templates/components/item-list.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";

/** One first step: an admin destination gated by the viewer's surface, or a
 *  public page gated by the Site feature. */
export type WelcomeStep =
  | {
      readonly destination: AdminStaticDestinationId;
      readonly labelKey: string;
    }
  | {
      readonly href: string;
      readonly labelKey: string;
    };

/** The first steps, in the order a new owner meets them. Modifiers are not a
 *  first step: they exist only after the owner turns them on in settings. */
export const WELCOME_STEPS: readonly WelcomeStep[] = [
  {
    destination: "listingNew",
    labelKey: "admin.dashboard.welcome.step_add_listing",
  },
  {
    href: "/listings",
    labelKey: "admin.dashboard.welcome.step_test_booking",
  },
  {
    destination: "settingsDomains",
    labelKey: "admin.dashboard.welcome.step_address",
  },
];

/** One step line: the label, as a link when its page is open. */
const welcomeStepLine =
  (surface: AdminSurfaceContext) =>
  (step: WelcomeStep): JSX.Element => {
    const label = t(step.labelKey);
    if ("destination" in step) {
      return (
        <SurfaceLink route={step.destination} surface={surface}>
          {label}
        </SurfaceLink>
      );
    }
    return surface.features.site ? (
      <a href={step.href}>{label}</a>
    ) : (
      <span>{label}</span>
    );
  };

/** The page shows the welcome steps and dismiss button only to the owner. */
export const WelcomeBanner = ({
  surface,
}: {
  surface: AdminSurfaceContext;
}): JSX.Element => (
  <section class="welcome-banner">
    <div class="prose">
      <h2>{t("admin.dashboard.welcome.heading")}</h2>
      <p>{t("admin.dashboard.welcome.intro")}</p>
      <ItemList items={WELCOME_STEPS} render={welcomeStepLine(surface)} />
    </div>
    <AdminPostForm action="/admin/welcome/dismiss" layout="inline">
      <button class="btn" type="submit">
        {t("admin.dashboard.welcome.dismiss")}
      </button>
    </AdminPostForm>
  </section>
);
