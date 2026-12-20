/**
 * Public pages - home, listings, terms, contact
 */

import { readPage } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import {
  errorRedirect,
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { createFormRoute } from "#shared/app-forms.ts";
import { BOTPOISON_FIELD, verifyBotpoisonSolution } from "#shared/botpoison.ts";
import { getBotpoisonPublicKey, isBotpoisonEnabled } from "#shared/config.ts";
import { sendContactMessage } from "#shared/contact-form.ts";
import { isContactFormActive } from "#shared/contact-form-state.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { getContactForm } from "#shared/forms/contact.ts";
import { messageFailure } from "#shared/inbound-message.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { publicListingsPageServes } from "#shared/public-listings-mode.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { loadSortedListings } from "#shared/sort-listings.ts";
import {
  contactPage,
  type PublicPageType,
  publicSitePage,
} from "#templates/public/basic-pages.tsx";
import { homepagePage } from "#templates/public/homepage.tsx";
import { loadBookableGroupsAndClassification } from "./group-liveness.ts";
import { pageLayout } from "./page-media.ts";
import {
  loadCatalogPageCards,
  startCardReads,
} from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";
import { definePageRead } from "./verified-page-read.ts";

/** One entry per page. Only the menu and picture URLs outlive a request. */
const fixedMenu = (text: () => string | null) =>
  definePageRead({
    cache: "fixed",
    read: () => readPage(pageLayout(text())),
  });

const contactMenu = fixedMenu(() => settingsRead.contactPageText);
const textMenus = {
  home: fixedMenu(() => settingsRead.homepageText),
  terms: fixedMenu(() => settingsRead.terms),
} satisfies Record<PublicPageType, ReturnType<typeof fixedMenu>>;

const renderPublicPage = async (
  pageType: PublicPageType,
  content: string | null,
): Promise<Response> =>
  htmlResponse(
    publicSitePage(
      pageType,
      (await textMenus[pageType]()).nav,
      settingsRead.websiteTitle,
      content,
    ),
  );

/** Handle GET / (home page) - redirect to admin or show public site */
export const handleHome: ResponseHandler = () =>
  requirePublicSite(() => renderPublicPage("home", settingsRead.homepageText));

/** Handle GET /listings - public listings listing. Shows every active, visible
 * listing alongside the non-hidden groups. (Type filtering lives on the admin
 * listings dashboard, not the public page.) When daily listings are shown, a
 * `?date=` filter resolves their per-date availability (#51). Any package with
 * a member unavailable on that date reads as sold out too. */
export const handlePublicListings: ResponseHandler<[request: Request]> = (
  request,
) =>
  requirePublicSite(async () => {
    if (
      !publicListingsPageServes(
        settingsRead.features.categories,
        settingsRead.publicListingsMode,
      )
    ) {
      return notFoundResponse();
    }
    const listingsLoad = loadSortedListings(isPublicListing);
    // Start the card reads first. Their continuation on the listings load
    // registers ahead of the group decision's, so both read sets run together.
    const [cardReads, loaded, { listings, holidays }, nav] = await Promise.all([
      startCardReads(listingsLoad),
      loadBookableGroupsAndClassification(listingsLoad),
      listingsLoad,
      publicNavProps(null),
    ]);
    const cards = await loadCatalogPageCards(
      request,
      cardReads,
      listings,
      loaded.groups,
      holidays,
      settingsRead.listingsIntroText,
      true,
      loaded.classification,
    );
    return htmlResponse(
      homepagePage(
        cards.entries,
        settingsRead.websiteTitle,
        cards.groupView.packages,
        cards.childStateOf,
        cards.dateFilter,
        nav,
        cards.groupView.soldOutPackageIds,
        cards.requestedDate,
        cards.attributesByListing,
        cards.galleryView,
        {
          groupImages: cards.groupView.images,
          ...(settingsRead.listingsIntroText
            ? { introText: settingsRead.listingsIntroText }
            : {}),
        },
      ),
    );
  });

/** Handle GET /terms - public terms and conditions page (404 when empty) */
export const handlePublicTerms: ResponseHandler = () =>
  requirePublicSite(async () => {
    if (!settingsRead.terms) return notFoundResponse();
    return renderPublicPage("terms", settingsRead.terms);
  });

/** Render the contact page (descriptive text and/or the message form).
 * 404 when there is neither contact text nor an active form to show.
 * A fresh CSRF token is minted before rendering when the form is shown. */
const renderContactPage = async (): Promise<Response> => {
  const formActive = isContactFormActive();
  const content = settingsRead.contactPageText;
  if (!content && !formActive) return notFoundResponse();
  if (formActive) await signCsrfToken();
  const { nav } = formActive
    ? await readPage(pageLayout(content))
    : await contactMenu();
  return htmlResponse(
    contactPage({
      botpoisonPublicKey: getBotpoisonPublicKey(),
      content,
      formActive,
      nav,
      websiteTitle: settingsRead.websiteTitle,
    }),
  );
};

/** Handle GET /contact - public contact page (404 when empty and form off) */
export const handlePublicContact: ResponseHandler<[request: Request]> = () =>
  requirePublicSite(renderContactPage);

const CONTACT_PATH = "/contact";
const VERIFICATION_STATUS = { failed: 502, refused: 422, unavailable: 503 };

/** Validate, run Botpoison verification, and deliver to the owner. */
const contactSubmitRoute = createFormRoute({
  errorRedirect: CONTACT_PATH,
  form: getContactForm,
  onValid: async ({ form, values: { email, message } }) => {
    if (isBotpoisonEnabled()) {
      const verdict = await verifyBotpoisonSolution(
        form.getString(BOTPOISON_FIELD),
      );
      if (verdict !== "verified") {
        return errorRedirect(
          CONTACT_PATH,
          t("public.verification_failed"),
          undefined,
          VERIFICATION_STATUS[verdict],
        );
      }
    }

    const delivery = await sendContactMessage(email, message);
    if (delivery !== "sent") {
      const failure = messageFailure(delivery);
      return errorRedirect(
        CONTACT_PATH,
        failure.message,
        undefined,
        failure.status,
      );
    }
    return redirect(CONTACT_PATH, t("public.message_sent"), true);
  },
  restoreDraft: true,
});

/** Handle POST /contact - contact form submission. 404 when the form is not
 * active so the endpoint only exists when the feature is fully configured. */
export const handlePublicContactSubmit: ResponseHandler<[request: Request]> = (
  request,
) => {
  if (!isContactFormActive()) return notFoundResponse();
  return requirePublicSite(() => contactSubmitRoute(request));
};
