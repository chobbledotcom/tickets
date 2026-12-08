// effects: pure
/** Small menu diagrams for the visitor Listings link choices. */

import { t } from "#i18n";
import type { RadioIllustration } from "#shared/settings/form-schema.ts";

const MenuRow = ({
  active = false,
  child = false,
  label,
}: {
  active?: boolean;
  child?: boolean;
  label: string;
}): JSX.Element => (
  <span
    class={[
      "menu-preview-row",
      active ? "menu-preview-active" : "",
      child ? "menu-preview-child" : "",
    ]
      .filter(Boolean)
      .join(" ")}
  >
    {label}
  </span>
);

export const CategoryMenuIllustration = ({
  kind,
}: {
  kind: RadioIllustration;
}): JSX.Element => (
  <div aria-hidden="true" class="menu-preview">
    <MenuRow label={t("nav.public.home")} />
    {kind === "categories" ? (
      <>
        <MenuRow active label={t("settings.public_listings_preview_shows")} />
        <MenuRow label={t("settings.public_listings_preview_music")} />
      </>
    ) : (
      <>
        <MenuRow active label={t("terms.listings")} />
        {kind === "submenu" && (
          <>
            <MenuRow
              child
              label={t("settings.public_listings_preview_shows")}
            />
            <MenuRow
              child
              label={t("settings.public_listings_preview_music")}
            />
          </>
        )}
      </>
    )}
    <MenuRow label={t("nav.public.order")} />
  </div>
);
