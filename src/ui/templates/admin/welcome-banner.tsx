// effects: pure
/**
 * The new-owner welcome message on the dashboard: the first steps, one per
 * line, each a link to its page, until the owner dismisses it.
 */

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { isDomainsEnabled } from "#shared/config.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { ItemList } from "#templates/components/item-list.tsx";

/** One first step: the line's copy key and the page it opens. A gated step
 *  renders as plain text while its feature is off, matching its target route. */
export type WelcomeStep = {
  readonly href: string;
  readonly labelKey: string;
  readonly needsDomains?: true;
  readonly needsSite?: true;
};

/** The first steps, in the order a new owner meets them. Modifiers are not a
 *  first step: they exist only after the owner turns them on in settings. */
export const WELCOME_STEPS: readonly WelcomeStep[] = [
  {
    href: "/admin/listing/new",
    labelKey: "admin.dashboard.welcome.step_add_listing",
  },
  {
    href: "/listings",
    labelKey: "admin.dashboard.welcome.step_test_booking",
    needsSite: true,
  },
  {
    href: "/admin/settings/domains",
    labelKey: "admin.dashboard.welcome.step_address",
    needsDomains: true,
  },
];

const isStepBlocked = ({ needsDomains, needsSite }: WelcomeStep): boolean =>
  (needsSite === true && !settingsRead.features.site) ||
  (needsDomains === true && !isDomainsEnabled());

/** One step line: the label, as a link when its page is open. */
const WelcomeStepLine = (step: WelcomeStep): JSX.Element =>
  isStepBlocked(step) ? (
    <span>{t(step.labelKey)}</span>
  ) : (
    <a href={step.href}>{t(step.labelKey)}</a>
  );

/** The page shows the welcome steps and dismiss button only to the owner. */
export const WelcomeBanner = (): JSX.Element => (
  <section class="welcome-banner">
    <div class="prose">
      <h2>{t("admin.dashboard.welcome.heading")}</h2>
      <p>{t("admin.dashboard.welcome.intro")}</p>
      <ItemList items={WELCOME_STEPS} render={WelcomeStepLine} />
    </div>
    <AdminPostForm action="/admin/welcome/dismiss" layout="inline">
      <button class="btn" type="submit">
        {t("admin.dashboard.welcome.dismiss")}
      </button>
    </AdminPostForm>
  </section>
);
