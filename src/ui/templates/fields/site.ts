// effects: pure
/** Site page editor form fields (home, listings, contact, order intro, reviews). */

import { t } from "#i18n";
import { adminPattern } from "#shared/admin-surface.ts";
import { defineForm } from "#shared/forms/definition.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { choiceSettingOptions } from "#shared/settings/values.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";

/** A markdown text box for one site page, worded by the catalog keys under
 * `prefix` (`_label`, `_hint`, `_placeholder`). */
const siteTextarea = <Name extends string>(field: Name, prefix: string) =>
  ({
    hintHtml: `${t(`${prefix}_hint`, { max: `${MAX_TEXTAREA_LENGTH}` })} ${formattingHint()}`,
    id: field,
    label: t(`${prefix}_label`),
    markdown: true,
    maxlength: MAX_TEXTAREA_LENGTH,
    name: field,
    placeholder: t(`${prefix}_placeholder`),
    type: "textarea" as const,
  }) as const;

export const siteHomeForm = defineForm({
  fields: [
    {
      autocomplete: "off" as const,
      hint: t("site.home.title_hint", { max: `${MAX_INPUT_LENGTH}` }),
      id: "website_title",
      label: t("site.home.title_label"),
      maxlength: MAX_INPUT_LENGTH,
      name: "websiteTitle",
      type: "text" as const,
    },
    siteTextarea("homepageText", "site.home.text"),
  ] as const,
});

/** One Site editor page's Markdown text box: where it posts, and the setting
 *  it saves (the field name). */
const sitePageText = <const Action extends string, const Name extends string>(
  action: Action,
  field: Name,
  prefix: string,
) => {
  const box = siteTextarea(field, prefix);
  return { action, box, field, form: defineForm({ fields: [box] as const }) };
};

/** The Site editor pages that save one Markdown text box, and optionally switch
 * their public page on and off. The routes and the editor templates read this
 * one table. Each field name is also the name of the setting that it saves. The
 * routes keep the activity-log words. */
/* jscpd:ignore-start -- static site-page form specs, not code */
export const SITE_PAGE_FORMS = {
  contact: {
    page: adminPattern("siteContact"),
    text: sitePageText(
      adminPattern("siteContact"),
      "contactPageText",
      "site.contact.text",
    ),
    toggle: {
      action: adminPattern("siteContactFormToggle"),
      field: "contactFormEnabled",
      labelKey: "site.contact_form_enabled_label",
    },
  },
  listings: {
    page: adminPattern("siteListings"),
    text: sitePageText(
      adminPattern("siteListings"),
      "listingsIntroText",
      "site.listings.text",
    ),
  },
  order: {
    page: adminPattern("siteOrder"),
    text: sitePageText(
      adminPattern("siteOrder"),
      "orderIntroText",
      "site.order.text",
    ),
    toggle: {
      action: adminPattern("siteOrderToggle"),
      field: "orderEnabled",
      labelKey: "site.order_enabled_label",
    },
  },
  reviews: {
    page: adminPattern("siteReviews"),
    text: sitePageText(
      adminPattern("siteReviewsIntro"),
      "reviewsIntroText",
      "site.reviews.text",
    ),
    toggle: {
      action: adminPattern("siteReviewsToggle"),
      field: "reviewsEnabled",
      labelKey: "site.reviews_enabled_label",
    },
  },
} as const;

/** The choice settings on Site > Listings. Both the template and the save
 *  routes read this one table, so options, field names, and error messages stay
 *  aligned. */
export const SITE_LISTINGS_CHOICES = {
  listingMode: {
    action: adminPattern("siteListingsMode"),
    field: "listingMode",
    hintKey: "site.listings.mode_hint",
    invalidKey: "site.listings.invalid_mode",
    options: choiceSettingOptions(CONFIG_KEYS.LISTING_MODE, {
      image: "site.listings.mode_image",
      text: "site.listings.mode_text",
    }),
    submitLabelKey: "site.listings.save_mode",
    titleKey: "site.listings.mode",
  },
  publicListingsMode: {
    action: adminPattern("siteListingsCategoryMenu"),
    field: "publicListingsMode",
    hintKey: "site.listings.category_menu_hint",
    invalidKey: "site.listings.invalid_category_menu",
    options: choiceSettingOptions(CONFIG_KEYS.PUBLIC_LISTINGS_MODE, {
      categories: "site.listings.category_menu_categories",
      default: "site.listings.category_menu_default",
      submenu: "site.listings.category_menu_submenu",
    }),
    submitLabelKey: "site.listings.save_category_menu",
    titleKey: "site.listings.category_menu",
  },
} as const;
/* jscpd:ignore-end */

export type SitePageName = keyof typeof SITE_PAGE_FORMS;
export type SiteTogglePageName = {
  [K in SitePageName]: "toggle" extends keyof (typeof SITE_PAGE_FORMS)[K]
    ? K
    : never;
}[SitePageName];
export type SiteListingsChoiceName = keyof typeof SITE_LISTINGS_CHOICES;
