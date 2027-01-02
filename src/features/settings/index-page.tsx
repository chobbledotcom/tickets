import { t } from "#i18n";
import {
  type SettingsIndexItem,
  visibleSettingsIndex,
} from "#shared/admin/pages.ts";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { LinkItems } from "#templates/components/tab-strip.tsx";
import type { LabeledLink } from "#types";
import { SettingsPageIntro } from "./page-shell.tsx";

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
export const adminSettingsIndexPage = (): string =>
  renderAdminPageSpec({
    body: () => {
      const { entries, footer } = visibleSettingsIndex(
        currentAdminSurface(),
        t,
      );
      return <SettingsIndexBody entries={entries} footer={footer} />;
    },
    guide: true,
    route: "settings",
    title: t("settings.title"),
  });
