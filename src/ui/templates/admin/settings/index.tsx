import { t } from "#i18n";
import {
  type SettingsIndexItem,
  visibleSettingsIndex,
} from "#shared/admin-pages.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import {
  SettingsPageIntro,
  settingsPage,
} from "#templates/admin/settings/page-shell.tsx";
import { LinkItems } from "#templates/components/tab-strip.tsx";
import type { AdminSession, LabeledLink, Theme } from "#types";

const SettingsIndexBody = ({
  entries,
  footer,
}: {
  entries: readonly SettingsIndexItem[];
  footer: readonly LabeledLink[];
}): JSX.Element => (
  <>
    <SettingsPageIntro
      intro={t("settings.index_intro")}
      title={t("settings.title")}
    />
    <ul class="settings-index-links">
      {entries.map((entry) => (
        <li>
          <a href={entry.href}>{entry.label}</a>
          <p>{entry.summary}</p>
        </li>
      ))}
    </ul>
    <footer class="settings-index-footer">
      <ul class="settings-index-footer-links">
        <LinkItems links={footer} />
      </ul>
    </footer>
  </>
);

/** The Settings landing page: links with concise summaries, plus footer tools. */
export const adminSettingsIndexPage = (
  session: AdminSession,
  theme: Theme,
): string => {
  const { entries, footer } = visibleSettingsIndex(
    adminSurfaceContext(session.adminLevel),
    t,
  );
  return settingsPage(t("settings.title"), "settings")(session, theme)(
    <SettingsIndexBody entries={entries} footer={footer} />,
  );
};
