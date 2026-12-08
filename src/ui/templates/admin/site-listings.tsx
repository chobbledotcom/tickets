// effects: pure
/**
 * Admin Site > Listings page template. Renders the public `/listings` link
 * (when enabled) and one form for Listings intro, Listing mode, and Category
 * menu links.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { ChoiceOption } from "#shared/choice.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import type { ListingMode } from "#shared/listing-mode.ts";
import type { PublicListingsMode } from "#shared/public-listings-mode.ts";
import { siteDataPage } from "#templates/admin/site.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import {
  SITE_LISTINGS_CHOICES,
  SITE_PAGE_FORMS,
} from "#templates/fields/site.ts";

/** State of the public listings options on Site > Listings. */
export interface SiteListingsState {
  categoriesEnabled: boolean;
  listingMode: ListingMode;
  publicListingsMode: PublicListingsMode;
  publicUrlEnabled: boolean;
}

type PreviewRow = {
  readonly active?: true;
  readonly child?: true;
  readonly labelKey: string;
};

/* jscpd:ignore-start -- declarative preview rows, not code */
const PREVIEW_ROWS: Record<PublicListingsMode, readonly PreviewRow[]> = {
  categories: [
    { active: true, labelKey: "site.listings.category_menu_preview_shows" },
    { labelKey: "site.listings.category_menu_preview_music" },
  ],
  default: [{ active: true, labelKey: "terms.listings" }],
  hidden: [],
  submenu: [
    { active: true, labelKey: "terms.listings" },
    { child: true, labelKey: "site.listings.category_menu_preview_shows" },
    { child: true, labelKey: "site.listings.category_menu_preview_music" },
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

const CategoryMenuIllustration = ({
  mode,
}: {
  mode: PublicListingsMode;
}): JSX.Element => (
  <div aria-hidden="true" class="menu-preview">
    <MenuRow labelKey="nav.public.home" />
    {PREVIEW_ROWS[mode].map((row) => (
      <MenuRow {...row} />
    ))}
    <MenuRow labelKey="nav.public.order" />
  </div>
);

const choiceSection = <Value extends string>(
  spec: {
    readonly field: string;
    readonly hintKey: string;
    readonly options: readonly ChoiceOption<Value>[];
    readonly titleKey: string;
  },
  selected: Value,
  className: string,
  renderOption: (option: ChoiceOption<Value>) => Child,
): JSX.Element => (
  <AdminFieldset legend={t(spec.titleKey)}>
    <p>{t(spec.hintKey)}</p>
    <fieldset class={className}>
      {spec.options.map((option) => (
        <RadioOption
          checked={selected === option.value}
          name={spec.field}
          value={option.value}
        >
          {renderOption(option)}
        </RadioOption>
      ))}
    </fieldset>
  </AdminFieldset>
);

/**
 * Listings page editor. Sets the `/listings` intro text, listing card mode,
 * and public category menu links in one form.
 */
export const adminSiteListingsPage = siteDataPage<string, SiteListingsState>(
  "site.listings_title",
  "siteListings",
  (introText, state) => (
    <>
      {state.publicUrlEnabled && (
        <p>
          {t("common.public_url")}:{" "}
          <a href="/listings" rel="noopener" target="_blank">
            /listings
          </a>
        </p>
      )}

      <AdminSaveForm
        action={SITE_PAGE_FORMS.listings.page}
        layout="sections"
        submitLabel={t("common.save")}
      >
        <AdminFieldset legend={t("site.listings.text_label")}>
          <Raw
            html={renderField(SITE_PAGE_FORMS.listings.text.box, introText)}
          />
        </AdminFieldset>

        {choiceSection(
          SITE_LISTINGS_CHOICES.listingMode,
          state.listingMode,
          "radios",
          (option) => t(option.labelKey),
        )}

        {state.categoriesEnabled &&
          choiceSection(
            SITE_LISTINGS_CHOICES.publicListingsMode,
            state.publicListingsMode,
            "radios category-menu-options",
            (option) => [
              <span class="category-menu-option-label">
                {t(option.labelKey)}
              </span>,
              <CategoryMenuIllustration mode={option.value} />,
            ],
          )}
      </AdminSaveForm>
    </>
  ),
  "site.listings.heading",
);
