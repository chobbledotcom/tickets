// effects: pure
/**
 * Admin Site > Listings page template: Listings intro text, Listing mode
 * (text vs image gallery), and Category menu links (when Categories is on).
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { ChoiceOption } from "#shared/choice.ts";
import type { ListingMode } from "#shared/listing-mode.ts";
import type { PublicListingsMode } from "#shared/public-listings-mode.ts";
import { siteTextDataPage } from "#templates/admin/site.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { RadioOption } from "#templates/components/radio-option.tsx";
import { SITE_LISTINGS_CHOICES } from "#templates/fields/site.ts";

/** State of the public listings options on Site > Listings. */
export interface SiteListingsState {
  categoriesEnabled: boolean;
  listingMode: ListingMode;
  publicListingsMode: PublicListingsMode;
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

const choiceRadioForm = <Value extends string>(
  spec: {
    readonly action: string;
    readonly field: string;
    readonly hintKey: string;
    readonly options: readonly ChoiceOption<Value>[];
    readonly submitLabelKey: string;
    readonly titleKey: string;
  },
  selected: Value,
  className: string,
  renderOption: (option: ChoiceOption<Value>) => Child,
): JSX.Element => (
  <AdminSaveForm
    action={spec.action}
    legend={t(spec.titleKey)}
    submitLabel={t(spec.submitLabelKey)}
  >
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
  </AdminSaveForm>
);

/**
 * Listings page editor. Sets the `/listings` intro text, listing card mode,
 * and public category menu links when Categories is on.
 */
export const adminSiteListingsPage = siteTextDataPage<SiteListingsState>(
  "listings",
  "site.listings_title",
  "site.listings.heading",
  "siteListings",
  (state) => (
    <>
      {choiceRadioForm(
        SITE_LISTINGS_CHOICES.listingMode,
        state.listingMode,
        "radios",
        (option) => t(option.labelKey),
      )}

      {state.categoriesEnabled &&
        choiceRadioForm(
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
    </>
  ),
);
