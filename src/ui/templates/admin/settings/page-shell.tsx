// effects: pure
/**
 * Shared opener for the settings-family pages (settings and debug). Each one
 * is a themed admin page that always closes with the settings guide footer.
 * This shell owns that shape, so each page only declares its title, route, and
 * body.
 */

import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { ProseTitle } from "#templates/components/prose-titled.tsx";
import { TabStrip } from "#templates/components/tab-strip.tsx";
import type { AdminSession, Theme } from "#types";

/** A tab strip shared by tabbed settings pages. */
export const SettingsTabStrip = <Tab extends string>({
  active,
  tabs,
}: {
  active: Tab;
  tabs: readonly (readonly [Tab, string, string])[];
}): JSX.Element => (
  <TabStrip
    label={t("settings.tabs_label")}
    tabs={tabs.map(([id, href, labelKey]) => ({
      active: active === id,
      href,
      label: t(labelKey),
    }))}
  />
);

/** A standalone warning callout shown inside a settings view. */
export const SettingsAside = ({
  messageKey,
}: {
  messageKey: string;
}): JSX.Element => (
  <article>
    <aside>
      <p>{t(messageKey)}</p>
    </aside>
  </article>
);

/** The heading and intro that open a settings-family page. */
export const SettingsPageIntro = ({
  intro,
  title,
}: {
  intro: string;
  title: string;
}): JSX.Element => (
  <ProseTitle as="div" level={1} title={title}>
    <p>{intro}</p>
  </ProseTitle>
);

/** Open a settings page. Pass the title and the route that the nav marks. Then
 * pass the session and the saved theme of the site, then the page body. The
 * settings guide footer always follows the body. */
export const settingsPage =
  (title: string, route: AdminDestinationId) =>
  (session: AdminSession, theme: Theme) =>
  (body: JSX.Element): string =>
    renderAdminPageSpec({
      body,
      guide: true,
      route,
      session,
      theme,
      title,
    });
