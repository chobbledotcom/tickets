import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin site page editor routes - manage public site content.
 * Access: owner + editor (managers stay excluded — see SITE_ADMIN_LEVELS).
 */

import { logActivity } from "#db/activity-log.ts";
import { getAllListings } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { t } from "#i18n";
import {
  settingsHandler,
  settingsToggle,
} from "#routes/admin/settings/helpers.ts";
import {
  type AuthSession,
  requireSiteOr,
  SITE_FORM,
  sitePage,
} from "#routes/auth.ts";
import { authFlashPage } from "#routes/auth-flash-page.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { isBotpoisonEnabled } from "#shared/config.ts";
import {
  applyDemoOverrides,
  type DemoFieldMap,
  SITE_CONTACT_DEMO_FIELDS,
  SITE_HOME_DEMO_FIELDS,
} from "#shared/demo/overrides.ts";
import { readSubmittedMarkdown } from "#shared/forms/submitted-value.ts";
import { maxTextareaValidator } from "#shared/forms/textarea-limit.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { ListingMode } from "#shared/listing-mode.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import {
  type PublicListingsMode,
  publicListingsPageServes,
} from "#shared/public-listings-mode.ts";
import type { RequestRoute } from "#shared/response-steps.ts";
import {
  adminSiteContactPage,
  adminSiteHomePage,
  adminSiteOrderPage,
} from "#templates/admin/site.tsx";
import { adminSiteListingsPage } from "#templates/admin/site-listings.tsx";
import {
  SITE_LISTINGS_CHOICES,
  SITE_PAGE_FORMS,
  type SiteTogglePageName,
  siteHomeForm,
} from "#templates/fields/site.ts";

/** Count active, visible listings — every one appears on the order page. */
const countOrderListings = async (): Promise<number> => {
  const listings = await getAllListings();
  return listings.filter(isPublicListing).length;
};

type PageRenderer = (
  session: AuthSession,
  error?: string,
  success?: string,
) => string;

/** Site-editing GET route that renders a site editor page */
const siteGetRoute = (render: PageRenderer): RequestRoute =>
  authFlashPage(requireSiteOr, render);

/** Render homepage editor with current state */
const renderHomePage: PageRenderer = (session, error, success) =>
  adminSiteHomePage(
    session,
    settings.websiteTitle,
    settings.homepageText,
    error,
    success,
  );

/** Render contact editor with current state */
const renderContactPage: PageRenderer = (session, error, success) =>
  adminSiteContactPage(
    session,
    settings.contactPageText,
    {
      botpoisonEnabled: isBotpoisonEnabled(),
      enabled: settings.contactFormEnabled,
      hasBusinessEmail: settings.businessEmail !== "",
    },
    error,
    success,
  );

/** Render listings page editor with current state */
const renderListingsPage: PageRenderer = (session, error, success) =>
  adminSiteListingsPage(
    session,
    settings.listingsIntroText,
    {
      categoriesEnabled: settings.features.categories,
      listingMode: settings.listingMode,
      publicListingsMode: settings.publicListingsMode,
      publicUrlEnabled:
        settings.features.site &&
        publicListingsPageServes(
          settings.features.categories,
          settings.publicListingsMode,
        ),
    },
    error,
    success,
  );

/** Handle POST /admin/site - save homepage */
const handleSiteHomePost = createAuthedFormRoute({
  auth: SITE_FORM,
  form: {
    validate: (form) => {
      applyDemoOverrides(form, SITE_HOME_DEMO_FIELDS);
      return siteHomeForm.validate(form);
    },
  },
  onInvalid: ({ error }) => errorRedirect("/admin/site", error),
  onValid: async ({ values }) => {
    await settings.update.websiteTitle(values.websiteTitle);
    await settings.update.homepageText(values.homepageText);
    await logActivity("Homepage updated");
    return redirect("/admin/site", t("site.homepage_updated"), true);
  },
});

/** The words of each Site editor page's writes. `text` names the text box in
 *  its length error, and `toggle` names the switch in the activity log. The
 *  contact text also masks the saved text with demo samples. */
/* jscpd:ignore-start -- static data, not code */
const SITE_PAGE_WORDS: Record<
  SiteTogglePageName,
  { demo?: DemoFieldMap; log: string; text: string; toggle: string }
> = {
  contact: {
    demo: SITE_CONTACT_DEMO_FIELDS,
    log: "Contact page updated",
    text: "Contact page text",
    toggle: "Contact form",
  },
  order: {
    log: "Order page updated",
    text: "Order intro",
    toggle: "Order page",
  },
  reviews: {
    log: "Reviews page updated",
    text: "Reviews intro",
    toggle: "Reviews page",
  },
};
/* jscpd:ignore-end */

/** One Site editor page's Markdown text write. It returns to the editor. */
const siteTextHandler = (name: SiteTogglePageName): RequestRoute => {
  const { page, text } = SITE_PAGE_FORMS[name];
  const words = SITE_PAGE_WORDS[name];
  return settingsHandler({
    auth: SITE_FORM,
    extract: (form) => {
      if (words.demo) applyDemoOverrides(form, words.demo);
      return readSubmittedMarkdown(form, text.field);
    },
    log: () => words.log,
    redirectTo: page,
    save: settings.update[text.field],
    validate: maxTextareaValidator(MAX_TEXTAREA_LENGTH, words.text),
  });
};

/** One Site editor page's public-page switch write. It returns to the editor. */
const siteToggleHandler = (name: SiteTogglePageName): RequestRoute => {
  const { page, toggle } = SITE_PAGE_FORMS[name];
  return settingsToggle({
    auth: SITE_FORM,
    field: toggle.field,
    label: SITE_PAGE_WORDS[name].toggle,
    redirectTo: page,
    save: settings.update[toggle.field],
  });
};

const offeredValues = (
  options: readonly { readonly value: string }[],
): readonly string[] => options.map(({ value }) => value);

const LISTING_MODE_OFFERED = offeredValues(
  SITE_LISTINGS_CHOICES.listingMode.options,
);
const PUBLIC_LISTINGS_MODE_OFFERED = offeredValues(
  SITE_LISTINGS_CHOICES.publicListingsMode.options,
);
const validateListingsIntro = maxTextareaValidator(
  MAX_TEXTAREA_LENGTH,
  "Listings intro",
);

/** Handle POST /admin/site/listings — save Listings intro, Listing mode, and
 *  Category menu links (when Categories is on) in one submission. */
const handleSiteListingsPost = settingsHandler<{
  listingMode: string;
  listingsIntroText: string;
  publicListingsMode: string | null;
}>({
  auth: SITE_FORM,
  extract: (form) => ({
    listingMode: form.getString(SITE_LISTINGS_CHOICES.listingMode.field),
    listingsIntroText: readSubmittedMarkdown(
      form,
      SITE_PAGE_FORMS.listings.text.field,
    ),
    publicListingsMode: settings.features.categories
      ? form.getString(SITE_LISTINGS_CHOICES.publicListingsMode.field)
      : null,
  }),
  log: () => "Listings page updated",
  redirectTo: SITE_PAGE_FORMS.listings.page,
  save: async ({ listingMode, listingsIntroText, publicListingsMode }) => {
    await settings.update.listingsIntroText(listingsIntroText);
    await settings.update.listingMode(listingMode as ListingMode);
    if (publicListingsMode !== null) {
      await settings.update.publicListingsMode(
        publicListingsMode as PublicListingsMode,
      );
    }
  },
  validate: ({ listingMode, listingsIntroText, publicListingsMode }) => {
    const introError = validateListingsIntro(listingsIntroText);
    if (introError !== null) return introError;
    if (!LISTING_MODE_OFFERED.includes(listingMode)) {
      return t(SITE_LISTINGS_CHOICES.listingMode.invalidKey);
    }
    if (
      publicListingsMode !== null &&
      !PUBLIC_LISTINGS_MODE_OFFERED.includes(publicListingsMode)
    ) {
      return t(SITE_LISTINGS_CHOICES.publicListingsMode.invalidKey);
    }
    return null;
  },
});

type SiteToggleForm = (typeof SITE_PAGE_FORMS)[SiteTogglePageName];
type SitePageRoute = `POST ${SiteToggleForm["text" | "toggle"]["action"]}`;

/** The text and switch POST routes, generated from the Site page table. */
const sitePageRoutes = Object.fromEntries(
  (Object.keys(SITE_PAGE_WORDS) as SiteTogglePageName[]).flatMap((name) => [
    [`POST ${SITE_PAGE_FORMS[name].text.action}`, siteTextHandler(name)],
    [`POST ${SITE_PAGE_FORMS[name].toggle.action}`, siteToggleHandler(name)],
  ]),
) as { [Route in SitePageRoute]: RequestRoute };

/** Handle GET /admin/site/order - order page editor.
 * Loads the live listing count so the editor can warn when there is nothing to
 * show, then renders the toggle + intro-text forms. */
const handleSiteOrderGet = sitePage(async (session, _request, flash) => {
  const listingCount = await countOrderListings();
  return adminSiteOrderPage(
    session,
    settings.orderIntroText,
    { enabled: settings.orderEnabled, listingCount },
    flash.error,
    flash.success,
  );
});

/** Site editor routes */
export const adminHandlers = defineAdminRoutes({
  ...sitePageRoutes,
  "GET /admin/site": siteGetRoute(renderHomePage),
  "GET /admin/site/contact": siteGetRoute(renderContactPage),
  "GET /admin/site/listings": siteGetRoute(renderListingsPage),
  "GET /admin/site/order": handleSiteOrderGet,
  "POST /admin/site": handleSiteHomePost,
  "POST /admin/site/listings": handleSiteListingsPost,
});
