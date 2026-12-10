import { t } from "#i18n";
import {
  type SettingsFooterLink,
  type SettingsIndexItem,
  visibleSettingsIndex,
} from "#shared/admin-pages.ts";
import { navCtx } from "#templates/admin/nav.tsx";
import {
  SettingsPageIntro,
  settingsPage,
} from "#templates/admin/settings/page-shell.tsx";
import { LinkItems } from "#templates/components/tab-strip.tsx";
import type { AdminSession, Theme } from "#types";

const SettingsIndexBody = ({
  entries,
  footer,
}: {
  entries: readonly SettingsIndexItem[];
  footer: readonly SettingsFooterLink[];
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
    navCtx(session.adminLevel),
    t,
  );
  return settingsPage(t("settings.title"), "settings")(session, theme)(
    <SettingsIndexBody entries={entries} footer={footer} />,
  );
};
