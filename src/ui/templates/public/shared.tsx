// effects: pure
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { isContactFormActive } from "#shared/contact-form-state.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import type { NavLevel, NavModel, NavNode } from "#shared/site-pages/types.ts";
import {
  LabelledAmount,
  type LabelledAmountProps,
} from "#templates/components/labelled-amount.tsx";
import { leveledNav, nodeLis } from "#templates/components/nav.tsx";
import { Layout } from "#templates/layout.tsx";
import type { Group, Image, ItemImageColumns, LabeledLink } from "#types";

/** One category link in the public navigation, with its active-page flag. */
export type PublicCategoryLink = LabeledLink & { readonly active?: boolean };

/** How the public navigation shows Listings and category links. The four
 *  modes are mutually exclusive, so impossible combinations cannot compile. */
export type PublicListingsNav =
  | { readonly kind: "default" }
  | { readonly kind: "hidden" }
  | { readonly kind: "submenu"; readonly links: readonly PublicCategoryLink[] }
  | {
      readonly kind: "categories";
      readonly links: readonly PublicCategoryLink[];
    };

/** Everything {@link PublicNav} renders: the settings-driven page flags, the
 *  news and reviews flags, the Listings/category nav state, and the site-pages
 *  tree (built per request by `publicNavProps`, site-nav.ts). */
export type PublicNavProps = {
  hasTerms: boolean;
  hasContact: boolean;
  hasNews: boolean;
  hasOrder: boolean;
  hasReviews: boolean;
  listingsNav: PublicListingsNav;
  pages: NavModel;
};

/** A root nav `<li>` link, included only when `show` is true. The result is a
 *  one-element array so it splices cleanly into the root list, or nothing when
 *  the page is disabled. `label` is the link body. It is plain text, or
 *  `<Raw>` for the terms link that carries markup. */
const optionalNavItem = (
  show: boolean,
  href: string,
  label: Child,
): JSX.Element[] =>
  show
    ? [
        <li>
          <a href={href}>{label}</a>
        </li>,
      ]
    : [];

const labeledLinkLis = (links: readonly PublicCategoryLink[]): JSX.Element[] =>
  links.map((link) => (
    <li>
      <a class={link.active ? "active" : undefined} href={link.href}>
        {link.label}
      </a>
    </li>
  ));

const listingsRootItems = (
  listingsNav: PublicListingsNav,
  desktop: boolean,
): JSX.Element[] => {
  if (listingsNav.kind === "hidden") return [];
  if (listingsNav.kind === "categories") {
    return labeledLinkLis(listingsNav.links);
  }
  const subnav =
    listingsNav.kind === "submenu" &&
    desktop &&
    listingsNav.links.length > 0 ? (
      <ul class="admin-subnav listing-category-subnav">
        {labeledLinkLis(listingsNav.links)}
      </ul>
    ) : null;
  return [
    <li>
      <a href="/listings">{t("terms.listings")}</a>
      {subnav}
    </li>,
  ];
};

/** The fixed root links, with the root page nodes spliced between Listings and
 * the Order/News/Terms/Contact group ("between listings and contact"). Each
 * page `<li>` can carry extra children. The desktop nesting supplies them. */
const rootItems = (
  {
    hasTerms,
    hasContact,
    hasNews,
    hasOrder,
    hasReviews,
    listingsNav,
    pages,
  }: PublicNavProps,
  nested: (node: NavNode) => JSX.Element | null,
  desktop: boolean,
): JSX.Element[] => [
  <li>
    <a href="/">{t("nav.public.home")}</a>
  </li>,
  ...listingsRootItems(listingsNav, desktop),
  ...nodeLis(pages.rootPageNodes, nested),
  ...optionalNavItem(hasOrder, "/order", t("nav.public.order")),
  ...optionalNavItem(hasNews, "/news", t("nav.public.news")),
  ...optionalNavItem(hasReviews, "/reviews", t("nav.public.reviews")),
  ...optionalNavItem(hasTerms, "/terms", <Raw html={t("nav.public.terms")} />),
  ...optionalNavItem(hasContact, "/contact", t("nav.public.contact")),
];

/** The mobile bar for the categories under the Listings link. */
const categoryMobileLevels = (
  listingsNav: PublicListingsNav,
): readonly NavLevel[] =>
  listingsNav.kind !== "submenu" || listingsNav.links.length === 0
    ? []
    : [
        {
          label: t("public.categories"),
          nodes: listingsNav.links.map((link) => ({
            active: link.active === true,
            href: link.href,
            label: link.label,
            live: true,
          })),
        },
      ];

/**
 * Public site navigation: fixed links (Home, Listings, Order/Terms/Contact
 * when enabled) with root pages spliced in between. Renders recursive
 * contextual submenus along the active chain via the shared `leveledNav`.
 * Must NOT carry the admin `#main-nav` id. The stylesheet treats `#main-nav`
 * as an admin page (full-bleed main, admin textareas), while public pages
 * keep the 1080px reading width.
 */
export const PublicNav = (props: PublicNavProps): JSX.Element =>
  leveledNav({
    label: t("nav.public.main"),
    levels: props.pages.submenuLevels,
    mobileLevels: categoryMobileLevels(props.listingsNav),
    rootLis: (nested, desktop) => rootItems(props, nested, desktop),
  });

export const navFlags = () => ({
  hasContact: !!settingsRead.contactPageText || isContactFormActive(),
  hasOrder: settingsRead.orderEnabled,
  hasTerms: !!settingsRead.terms,
});

/** The footer every public page ends with: the one admin-login link. */
export const LoginFooter = (): JSX.Element => (
  <footer class="homepage-footer">
    <p>
      <a href="/admin/login">{t("common.login")}</a>
    </p>
  </footer>
);

/** Operator-authored markdown rendered into the shared `.prose` block —
 * nothing at all when the markdown is empty. The render resolves the page's
 * img#N references through the request's page-image slot. */
export const MarkdownProse = ({
  markdown,
}: {
  markdown: string;
}): JSX.Element | null =>
  markdown ? (
    <div class="prose">
      <Raw html={renderMarkdown(markdown)} />
    </div>
  ) : null;

/** One gallery entry: the radio input, its full-size image, and (with more
 * than one image) its thumbnail label. The three stay adjacent siblings — the
 * stylesheet's `+` selectors depend on that order. */
const galleryEntry = (
  image: Image,
  index: number,
  withThumb: boolean,
): JSX.Element => (
  <>
    <input
      checked={index === 0}
      class="news-gallery-radio"
      id={`news-gallery-${index}`}
      name="news-gallery"
      type="radio"
    />
    <img
      alt={image.altText || image.name}
      class="news-gallery-full"
      src={getImageProxyUrl(image.filename)}
    />
    {withThumb && (
      <label class="news-gallery-thumb" for={`news-gallery-${index}`}>
        <img
          alt={t("public.gallery_thumb", { number: index + 1 })}
          src={getImageProxyUrl(image.filenameThumb)}
        />
      </label>
    )}
  </>
);

/** CSS-only image gallery shared across public pages. Renders nothing without
 * images. Shows the first image full-width. With multiple images, each entry
 * adds a radio-driven thumbnail to swap the main image without script. */
export const PublicImageGallery = ({
  images,
}: {
  images: readonly Image[];
}): JSX.Element | null =>
  images.length === 0 ? null : (
    <fieldset class="news-gallery">
      <legend class="visually-hidden">{t("public.gallery_label")}</legend>
      {images.map((image, index) =>
        galleryEntry(image, index, images.length > 1),
      )}
    </fieldset>
  );

/** A page title with the website title after it, when the site has one. */
export const titleWithSiteName = (
  base: string,
  websiteTitle: string,
): string => (websiteTitle ? `${base} - ${websiteTitle}` : base);

/** One `<link rel="alternate">` feed-discovery tag for the shared head. */
export const feedDiscoveryTag = (
  type: string,
  titleKey: string,
  href: string,
): string => {
  const attributes = [
    ["rel", "alternate"],
    ["type", type],
    ["title", t(titleKey)],
    ["href", href],
  ]
    .map(([name, value]) => `${name}="${value}"`)
    .join(" ");
  return `<link ${attributes} />`;
};

/**
 * Feed-discovery `<link>` tags for the page head — built on demand, not at
 * module scope. Each calls `t()`, and a module-level `t()` constructs the
 * isolate's first `IntlMessageFormat` at import time, which loads ~13ms of ICU
 * locale data. This module is eager (the public layout imports it), so a
 * module-level `t()` here paid that ICU init on every cold boot. As a function
 * the cost lands only when a page renders, so requests that render nothing
 * (feeds, webhooks, redirects) never pay it.
 *
 * The news tag appears only when the site has a post. `/news` and the feed
 * both answer 404 until one exists, so the head never advertises a dead feed.
 */
export const feedDiscoveryTags = (hasNews: boolean): string =>
  [
    feedDiscoveryTag(
      "application/rss+xml",
      "terms.listings",
      "/feeds/listings.rss",
    ),
    ...(hasNews
      ? [
          feedDiscoveryTag(
            "application/rss+xml",
            "nav.public.news",
            "/feeds/news.rss",
          ),
        ]
      : []),
    feedDiscoveryTag("text/calendar", "terms.listings", "/feeds/listings.ics"),
  ].join("\n");

const seoPageHead = (
  page: { name: string; metaTitle: string; metaDescription: string },
  websiteTitle: string,
  hasNews: boolean,
): { title: string; headExtra: string } => {
  const base = page.metaTitle || page.name;
  const metaTag = page.metaDescription
    ? `\n<meta name="description" content="${escapeHtml(page.metaDescription)}" />`
    : "";
  return {
    headExtra: feedDiscoveryTags(hasNews) + metaTag,
    title: titleWithSiteName(base, websiteTitle),
  };
};

/** The `<Layout>` shell every public page shares: the `public-page` content
 *  class, the head extras, the page title, and a `beforeContent` slot for the
 *  nav (and any homepage heading). Both public-page helpers render through it so
 *  the Layout prop block lives in one place. */
const PublicLayout = ({
  title,
  headExtra,
  beforeContent,
  children,
}: {
  title: string;
  headExtra: string;
  beforeContent: Child;
  children: Child;
}): JSX.Element => (
  <Layout
    beforeContent={beforeContent}
    contentClassName="public-page"
    family="public"
    headExtra={headExtra}
    title={title}
  >
    {children}
  </Layout>
);

/** Curried shell for an operator-authored SEO page (site page or news post).
 * Renders the SEO head, public nav, and (unless `showHeading` is false) the
 * page name as `<h1>`. A caller that renders its own heading inside the body
 * (such as news posts inside `.prose`) passes `showHeading: false`. */
export const publicSeoPage =
  (
    page: { name: string; metaTitle: string; metaDescription: string },
    nav: PublicNavProps,
    websiteTitle: string,
    { showHeading = true }: { showHeading?: boolean } = {},
  ) =>
  (body: Child): string => {
    const { title, headExtra } = seoPageHead(page, websiteTitle, nav.hasNews);
    return String(
      <PublicLayout
        beforeContent={<PublicNav {...nav} />}
        headExtra={headExtra}
        title={title}
      >
        {showHeading && <h1>{page.name}</h1>}
        {body}
      </PublicLayout>,
    );
  };

export const compareGroupsByName = (a: Group, b: Group): number =>
  a.name.localeCompare(b.name);

/** A `<p>`-wrapped money line — the order-total rows shared by the public
 *  balance page and the admin attendee-balance panel. `label` carries its own
 *  trailing punctuation. */
export const AmountLine = (props: LabelledAmountProps): JSX.Element => (
  <p>
    <LabelledAmount {...props} />
  </p>
);

export const PackagesSection = ({
  groups,
  children,
}: {
  groups: Group[];
  children: Child;
}): JSX.Element | null =>
  groups.length > 0 ? (
    <>
      <h2>{t("public.packages")}</h2>
      {children}
    </>
  ) : null;

/** Shared public-page shell. Set `showLoginFooter` only on the true homepage so
 *  visitors find the admin login link there. Every other public page omits it. */
export const publicPage =
  (
    title: string,
    websiteTitle: string,
    nav: PublicNavProps,
    showLoginFooter = false,
    headExtra: string = feedDiscoveryTags(nav.hasNews),
    showWebsiteTitle = true,
  ) =>
  (body: Child): string =>
    String(
      <PublicLayout
        beforeContent={
          <>
            {showWebsiteTitle && websiteTitle && <h1>{websiteTitle}</h1>}
            <PublicNav {...nav} />
          </>
        }
        headExtra={headExtra}
        title={title}
      >
        {body}
        {showLoginFooter && <LoginFooter />}
      </PublicLayout>,
    );

export const renderListingImage = (
  listing: Pick<ItemImageColumns, "imageUrl" | "imageThumbUrl"> & {
    imageAltText?: string | undefined;
  },
  className = "listing-image",
  options: { thumb?: boolean } = {},
): string => {
  const src =
    options.thumb && listing.imageThumbUrl
      ? listing.imageThumbUrl
      : listing.imageUrl;
  return src
    ? `<img src="${escapeHtml(getImageProxyUrl(src))}" alt="${escapeHtml(
        listing.imageAltText ?? "",
      )}" class="${className}" />`
    : "";
};
