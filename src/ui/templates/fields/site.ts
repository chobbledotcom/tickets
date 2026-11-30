/** Site page editor form fields (home, contact, order intro, reviews). */

import { t } from "#i18n";
import { adminPattern } from "#shared/admin-surface.ts";
import { defineForm } from "#shared/forms/definition.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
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

/** One site editor page whose only field is one markdown text box. */
const singleTextForm = <const Name extends string>(
  field: Name,
  prefix: string,
) => defineForm({ fields: [siteTextarea(field, prefix)] as const });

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
 * it saves (the field name). */
const sitePageText = <const Action extends string, const Name extends string>(
  action: Action,
  field: Name,
  prefix: string,
) => ({ action, field, form: singleTextForm(field, prefix) });

/** The Site editor pages that save one Markdown text box and switch their
 * public page on and off. The routes and the editor templates read this one
 * table. Each field name is also the name of the setting that it saves. The
 * routes keep the activity-log words. */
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

export type SitePageName = keyof typeof SITE_PAGE_FORMS;
