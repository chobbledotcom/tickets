// effects: pure
import { t } from "#i18n";
import { getSettingsNagItems } from "#shared/settings/nags.ts";
import { LinkList } from "#templates/components/item-list.tsx";
import type { LabeledLink } from "#types";

export const SettingsNagBanner = ({
  items = getSettingsNagItems(),
}: {
  items?: readonly LabeledLink[];
} = {}): JSX.Element | null => {
  if (items.length === 0) {
    return null;
  }
  return (
    <output class="settings-nag-banner">
      <p>
        <strong>{t("settings.nag_banner_heading")}</strong>
      </p>
      <LinkList items={items} />
    </output>
  );
};
