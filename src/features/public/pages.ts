/**
 * Public pages - home, listings, terms, contact
 */

import { getDb } from "#db/client.ts";
import type { ImageUrls } from "#db/image-urls.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { lazyRef } from "#fp";
import { t } from "#i18n";
import { requireMessageField, withCsrfForm } from "#routes/csrf.ts";
import {
  errorRedirect,
  htmlResponse,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { BOTPOISON_FIELD, verifyBotpoisonSolution } from "#shared/botpoison.ts";
import { registerCacheReset } from "#shared/cache-registry.ts";
import { getBotpoisonPublicKey, isBotpoisonEnabled } from "#shared/config.ts";
import { sendContactMessage } from "#shared/contact-form.ts";
import { isContactFormActive } from "#shared/contact-form-state.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import type { FormParams } from "#shared/form-data.ts";
import { getContactEmailForm } from "#shared/forms/contact.ts";
import { MESSAGE_SEND_FAILED } from "#shared/inbound-message.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { publicListingsPageServes } from "#shared/public-listings-mode.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import {
  getPageImageUrls,
  openingRevisionOrNull,
  writeRequestField,
} from "#shared/request-context.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { loadSortedListings } from "#shared/sort-listings.ts";
import {
  contactPage,
  type PublicPageType,
  publicSitePage,
} from "#templates/public/basic-pages.tsx";
import { homepagePage } from "#templates/public/homepage.tsx";
import { navFlags, type PublicNavProps } from "#templates/public/shared.tsx";
import { loadBookableGroupsAndClassification } from "./group-liveness.ts";
import {
  loadCatalogPageCards,
  startCardReads,
} from "./public-listing-cards.ts";
import { publicNavProps } from "./site-nav.ts";

type HomeMenu = {
  client: StatementClient;
  revision: string;
  nav: PublicNavProps;
  images: ImageUrls;
};

const [getHomeMenu, setHomeMenu] = lazyRef<HomeMenu | null>(() => null);
registerCacheReset(() => setHomeMenu(null));

/** Keep one verified menu and its image URLs, never the HTML or page text. */
const pageNav = async (
  pageType: PublicPageType,
  content: string | null,
): Promise<PublicNavProps> => {
  const revision = pageType === "home" ? openingRevisionOrNull() : null;
  if (revision === null) return publicNavProps(null, { content });

  const client = getDb();
  const cached = getHomeMenu();
  if (cached?.client === client && cached.revision === revision) {
    writeRequestField("pageImageUrls", cached.images);
    return { ...cached.nav, ...navFlags() };
  }

  const nav = await publicNavProps(null, { content });
  const images = getPageImageUrls();
  writeRequestField("saveVerifiedHomeMenu", () =>
    setHomeMenu({ client, images, nav, revision }),
  );
  return nav;
};

const renderPublicPage = async (
  pageType: PublicPageType,
  content: string | null,
): Promise<Response> =>
  htmlResponse(
    publicSitePage(
      pageType,
      await pageNav(pageType, content),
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
    const cardReads = startCardReads(listingsLoad);
    const [loaded, { listings, holidays }, nav] = await Promise.all([
      loadBookableGroupsAndClassification(listingsLoad),
      listingsLoad,
      publicNavProps(null),
      // Observed here, so a failed card read surfaces with the page's error.
      cardReads,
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
  if (!settingsRead.contactPageText && !formActive) return notFoundResponse();
  if (formActive) await signCsrfToken();
  return htmlResponse(
    contactPage({
      botpoisonPublicKey: getBotpoisonPublicKey(),
      content: settingsRead.contactPageText || null,
      formActive,
      nav: await publicNavProps(null, {
        content: settingsRead.contactPageText,
      }),
      websiteTitle: settingsRead.websiteTitle,
    }),
  );
};

/** Handle GET /contact - public contact page (404 when empty and form off) */
export const handlePublicContact: ResponseHandler<[request: Request]> = () =>
  requirePublicSite(renderContactPage);

/** Process a CSRF-checked contact form submission: validate, run Botpoison
 * verification, and only deliver to the owner when verification passes. */
const processContactSubmission = async (
  form: FormParams,
): Promise<Response> => {
  const result = getContactEmailForm().validate(form);
  if (!result.valid) {
    return errorRedirect("/contact", result.error);
  }
  const message = requireMessageField(form, "/contact");
  if (message instanceof Response) return message;

  if (isBotpoisonEnabled()) {
    const verified = await verifyBotpoisonSolution(
      form.getString(BOTPOISON_FIELD),
    );
    if (!verified) {
      return errorRedirect("/contact", t("public.verification_failed"));
    }
  }

  const sent = await sendContactMessage(result.values.email, message);
  if (!sent) return errorRedirect("/contact", MESSAGE_SEND_FAILED);
  return redirect("/contact", t("public.message_sent"), true);
};

/** Handle POST /contact - contact form submission. 404 when the form is not
 * active so the endpoint only exists when the feature is fully configured. */
export const handlePublicContactSubmit: ResponseHandler<[request: Request]> = (
  request,
) => {
  if (!isContactFormActive()) return notFoundResponse();
  return requirePublicSite(() =>
    withCsrfForm(
      request,
      (message) => errorRedirect("/contact", message),
      processContactSubmission,
    ),
  );
};
