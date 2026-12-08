// effects: pure
/** Small menu diagrams for the visitor Listings link choices. */

import { t } from "#i18n";
import type { SettingChoice } from "#shared/settings/values.ts";

type PreviewRow = {
  readonly active?: true;
  readonly child?: true;
  readonly labelKey: string;
};

/* jscpd:ignore-start -- declarative preview rows, not code */
const PREVIEW_ROWS: Record<
  SettingChoice<"public_listings_mode">,
  readonly PreviewRow[]
> = {
  categories: [
    { active: true, labelKey: "settings.public_listings_preview_shows" },
    { labelKey: "settings.public_listings_preview_music" },
  ],
  default: [{ active: true, labelKey: "terms.listings" }],
  submenu: [
    { active: true, labelKey: "terms.listings" },
    { child: true, labelKey: "settings.public_listings_preview_shows" },
    { child: true, labelKey: "settings.public_listings_preview_music" },
  ],
};
/* jscpd:ignore-end */

const MenuRow = ({ active, child, labelKey }: PreviewRow): JSX.Element => (
  <span
    class={[
      "menu-preview-row",
      active ? "menu-preview-active" : "",
      child ? "menu-preview-child" : "",
    ]
      .filter(Boolean)
      .join(" ")}
  >
    {t(labelKey)}
  </span>
);

export const CategoryMenuIllustration = ({
  mode,
}: {
  mode: SettingChoice<"public_listings_mode">;
}): JSX.Element => (
  <div aria-hidden="true" class="menu-preview">
    <MenuRow labelKey="nav.public.home" />
    {PREVIEW_ROWS[mode].map((row) => (
      <MenuRow {...row} />
    ))}
    <MenuRow labelKey="nav.public.order" />
  </div>
);
