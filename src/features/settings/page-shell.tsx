// effects: pure
/**
 * Shared opener for the settings-family pages (settings and debug). Each one
 * is a themed admin page that always closes with the settings guide footer.
 * This shell owns that shape, so each page only declares its title, route, and
 * body.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type {
  AdminDestinationId,
  AdminStaticDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import {
  EMAILS_ADMIN_PATH,
  EMAILS_CONFIRMATION_PATH,
  type EmailsTab,
  settingsPagePath,
} from "#shared/settings/pages.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import {
  renderAdminPageSpec,
  type SurfaceBody,
} from "#templates/admin/admin-page-spec.tsx";
import { catalogParagraph } from "#templates/admin/resource-pages.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { ProseHeading } from "#templates/components/prose-heading.tsx";
import { TabStrip } from "#templates/components/tab-strip.tsx";
import { renderListPartTable } from "#templates/components/table.tsx";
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

const EMAILS_TABS: readonly (readonly [EmailsTab, string, string])[] = [
  ["business", settingsPagePath("emails"), "settings.title"],
  [
    "confirmation",
    EMAILS_CONFIRMATION_PATH,
    "settings.email_templates.tab_confirmation",
  ],
  ["admin", EMAILS_ADMIN_PATH, "settings.email_templates.tab_admin"],
  ["bulk", "/admin/emails", "nav.sub.bulk_email"],
];

/** The four-tab strip shared by the Emails settings pages and Bulk email. */
export const EmailsTabStrip = ({
  active,
}: {
  active: EmailsTab;
}): JSX.Element => <SettingsTabStrip active={active} tabs={EMAILS_TABS} />;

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
  <ProseHeading heading={title}>
    <p>{intro}</p>
  </ProseHeading>
);

/** Open a settings page. Pass the title and the route that the nav marks. Then
 * pass the session and the saved theme of the site, then the page body. The
 * settings guide footer always follows the body. */
export const settingsPage =
  (title: string, route: AdminDestinationId) =>
  (session: AdminSession, theme: Theme) =>
  (body: SurfaceBody): string =>
    renderAdminPageSpec({
      body,
      guide: true,
      route,
      session,
      theme,
      title,
    });

/** Props for {@link InlineCreateForm}. */
type InlineCreateFormProps = {
  action: AdminStaticDestinationId;
  children: Child;
  id?: string | undefined;
  resource: string;
  surface: Pick<AdminSurfaceContext, "mode">;
};

/** An inline create form on a settings list page, hidden in read-only mode. */
export const InlineCreateForm = ({
  action,
  children,
  id,
  resource,
  surface,
}: InlineCreateFormProps): JSX.Element | null =>
  surface.mode !== "normal" ? null : (
    <AdminSaveForm
      action={adminPattern(action)}
      id={id}
      legend={t(`${resource}.add.heading`)}
      submitIcon="plus"
      submitLabel={t(`${resource}.add.submit`)}
    >
      {children}
    </AdminSaveForm>
  );

/** The list table of an inline-create settings page, or its empty note. */
export const settingsListTable = <TItem,>(
  items: TItem[],
  columns: readonly TableColumn<TItem>[],
  options: {
    emptyKey?: string;
    reorder?: ReorderColumnOptions<TItem>;
  },
): JSX.Element | null =>
  items.length === 0
    ? options.emptyKey === undefined
      ? null
      : catalogParagraph(options.emptyKey)
    : renderListPartTable(columns, items, options.reorder, undefined);
