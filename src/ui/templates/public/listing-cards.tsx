// effects: pure
/** Public listing and group cards (prose list and gallery grid layouts). */

import type { TicketListing } from "#booking/model.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { formatDatetimeLabel } from "#shared/dates.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { Badge } from "#templates/components/badge.tsx";
import { cardInner } from "#templates/components/card.tsx";
import type { Group, ItemImageColumns } from "#types";
import { listingAttributesHtml } from "./listing-attributes.ts";
import { listingPriceHtml } from "./listing-price.ts";
import { renderListingImage } from "./shared.tsx";

/** Red {@link Badge} status line for date-search failure messages ("Sold Out"
 *  and "Not available on {date}"). Rendered as a paragraph to sit inline with
 *  neighboring prose. */
const statusBadgeParagraph = (message: string): string =>
  `<p>${String(<Badge variant="danger">{message}</Badge>)}</p>`;

/** How a public listing card treats a child listing. Bookings never start from
 * a child, so it never gets a Book/Buy CTA. `"addon"` means a live parent page
 * offers it (shows the add-on note). `"unavailable"` means no active parent
 * offers it. `"none"` is a regular listing. */
export type ChildCardState = "none" | "addon" | "unavailable";

export const childCardState =
  (childIds: ReadonlySet<number>, addOnChildIds: ReadonlySet<number>) =>
  (id: number): ChildCardState =>
    addOnChildIds.has(id) ? "addon" : childIds.has(id) ? "unavailable" : "none";

/** The /listings `?date=` filter for daily cards. Present whenever the page
 * shows daily listings. Daily capacity is per date, so cards make no
 * availability claim until a visitor picks a date. The `date` field holds the
 * validated date (or null), and `unavailableIds` lists daily listings that
 * cannot serve it. */
export type DailyDateFilter = {
  date: string | null;
  unavailableIds: ReadonlySet<number>;
};

/** A daily card's `?date=`-filtered state. Can be `"serves"` (pre-selects the
 * date in its Book CTA), `"filtered-out"` when it cannot serve the date, or
 * `"none"` when unfiltered. */
type CardDateState =
  | { kind: "none" }
  | { kind: "serves"; date: string }
  | { kind: "filtered-out"; date: string };

const cardDateState = (
  info: TicketListing,
  filter: DailyDateFilter | null,
): CardDateState => {
  if (
    info.listing.listingType !== "daily" ||
    filter === null ||
    filter.date === null
  ) {
    return { kind: "none" };
  }
  return filter.unavailableIds.has(info.listing.id)
    ? { date: filter.date, kind: "filtered-out" }
    : { date: filter.date, kind: "serves" };
};

/** A card's booking CTA / status line, described in one place so the page
 *  cannot disagree with itself about a card:
 *  - `insideProse` — where the line sits. Date-search failures ("Sold Out",
 *    "Not available on {date}") render as a red {@link Badge} inside `.prose`.
 *    Other states sit after it.
 *  - `unavailable` — whether the card has no live booking path at all: the
 *    set a date search moves into the page's "Unavailable" section. An
 *    add-on note is not an availability failure (the item is bookable
 *    through its parent), so it stays with the available cards.
 *  - `bookable` — whether the CTA IS the live Book/Buy link (not a status
 *    note): the gallery card makes the whole card that link. */
type CardCta = {
  html: string;
  insideProse: boolean;
  unavailable: boolean;
  bookable: boolean;
};

/** The two prose-Badge failure states share one shape. */
const unavailableBadgeCta = (message: string): CardCta => ({
  bookable: false,
  html: statusBadgeParagraph(message),
  insideProse: true,
  unavailable: true,
});

/** Everything else renders after the prose block. Only the Book/Buy link CTA
 *  is `bookable`. */
const plainCta = (
  html: string,
  unavailable: boolean,
  bookable = false,
): CardCta => ({
  bookable,
  html,
  insideProse: false,
  unavailable,
});

/** The words on a public booking button. The listing's own text wins over
 *  the site text. Blank text in both falls back to the built-in words. */
const bookingButtonText = (
  listingText: string,
  siteText: string,
  fallback: string,
): string => escapeHtml(listingText.trim() || siteText.trim() || fallback);

/** Booking CTA or status line for a public listing card. A child listing is
 * never standalone-bookable, so it replaces Book/Buy with the add-on note (when
 * a parent is live) or the unavailable note. Sold-out, closed, and read-only
 * checks still run first so unavailable children report those states. */
const renderListingCardCta = (
  info: TicketListing,
  childState: ChildCardState,
  dateState: CardDateState,
  siteText: string,
): CardCta => {
  const { listing, isSoldOut, isClosed } = info;
  if (isSoldOut) return unavailableBadgeCta(t("public.sold_out"));
  if (isClosed || isReadOnly()) {
    return plainCta(
      `<p><strong>${t("public.registration_closed")}</strong></p>`,
      true,
    );
  }
  if (dateState.kind === "filtered-out") {
    return unavailableBadgeCta(
      t("public.date_filter.unavailable_on", {
        date: formatDateLabel(dateState.date),
      }),
    );
  }
  if (childState === "addon") {
    return plainCta(
      `<p><em>${t("public.available_with_other")}</em></p>`,
      false,
    );
  }
  if (childState === "unavailable") {
    return plainCta(
      `<p><strong>${t("public.currently_unavailable")}</strong></p>`,
      true,
    );
  }
  const bookLabel = bookingButtonText(
    listing.bookNowText,
    siteText,
    listing.purchaseOnly ? t("public.buy_now") : t("public.book_now"),
  );
  const dateQuery =
    dateState.kind === "serves"
      ? `?date=${encodeURIComponent(dateState.date)}`
      : "";
  return plainCta(
    `<p><a class="btn" href="/ticket/${escapeHtml(
      listing.slug,
    )}${dateQuery}">${bookLabel}</a></p>`,
    false,
    true,
  );
};

/** A card rendered to html, tagged with whether it belongs in the
 *  "Unavailable" section once a date search is active. */
export type RenderedCard = { html: string; unavailable: boolean };

/** A card's date and location lines. The prose card wraps each line in a
 *  paragraph and makes the location bold. The gallery card wraps each line in
 *  a plain span. Each line is empty when the listing has no such value. */
const cardDetailLinesHtml = (
  listing: TicketListing["listing"],
  line: (content: string, strong: boolean) => string,
): string => {
  const dateHtml = listing.date
    ? line(`<em>${escapeHtml(formatDatetimeLabel(listing.date))}</em>`, false)
    : "";
  const locationHtml = listing.location
    ? line(escapeHtml(listing.location), true)
    : "";
  return `${dateHtml}${locationHtml}`;
};

/** The page state one card body renders from. */
interface CardPageState {
  attributesByListing: ListingAttributesById;
  childStateOf: (id: number) => ChildCardState;
  dateFilter: DailyDateFilter | null;
  info: TicketListing;
  siteText: string;
}

/** Renders one listing's card in the layout the page asked for. */
type CardBody = (page: CardPageState) => RenderedCard;

/** A card renderer: the page's state first, then each listing. */
type CardRenderer = (
  childStateOf: (id: number) => ChildCardState,
  dateFilter: DailyDateFilter | null,
  attributesByListing: ListingAttributesById,
  siteText: string,
) => (info: TicketListing) => RenderedCard;

/** Build a card renderer: the page's state first, then each listing. Both
 *  card layouts share this shape, so the curry lives once. */
const cardRenderer =
  (body: CardBody): CardRenderer =>
  (childStateOf, dateFilter, attributesByListing, siteText) =>
  (info) =>
    body({ attributesByListing, childStateOf, dateFilter, info, siteText });

/** Render one listing card. */
export const renderListingCard = cardRenderer(
  ({ info, childStateOf, dateFilter, attributesByListing, siteText }) => {
    const { listing } = info;
    const linesHtml = cardDetailLinesHtml(
      listing,
      (content, strong) =>
        `<p>${strong ? `<strong>${content}</strong>` : content}</p>`,
    );
    const descriptionHtml = listing.description
      ? renderMarkdown(listing.description)
      : "";
    const attributesHtml = listingAttributesHtml(
      attributesByListing,
      listing.id,
    );
    const cta = renderListingCardCta(
      info,
      childStateOf(listing.id),
      cardDateState(info, dateFilter),
      siteText,
    );

    const proseHtml = `<div class="prose"><h2>${escapeHtml(
      listing.name,
    )}</h2>${linesHtml}${descriptionHtml}${attributesHtml}${
      cta.insideProse ? cta.html : ""
    }</div>`;
    return {
      html: `${proseHtml}${cta.insideProse ? "" : cta.html}`,
      unavailable: cta.unavailable,
    };
  },
);

/** A gallery card's detail lines: the price, then the date and location when
 *  present. */
const galleryDetailHtml = (listing: TicketListing["listing"]): string =>
  listingPriceHtml(listing) +
  cardDetailLinesHtml(listing, (content) => `<span>${content}</span>`);

/** A gallery card's picture. An item with no picture shows the site's header
 *  image (usually the logo) as a faded watermark, when one is set. */
const galleryCardImageHtml = (
  image?: Pick<ItemImageColumns, "imageAltText" | "imageThumbUrl" | "imageUrl">,
): string =>
  image?.imageUrl
    ? renderListingImage(image, "card-image", { thumb: true })
    : renderListingImage(
        { imageThumbUrl: "", imageUrl: settingsRead.headerImageUrl },
        "card-image card-image-placeholder",
      );

/** Render one listing as a product-gallery card — the shop-index look image
 *  mode gives the listings page. The shared media
 *  card (image, name, detail lines) reuses the order gallery's and news
 *  list's `.card` layout. A bookable listing's whole card is the Book/Buy
 *  link, while every non-bookable state keeps the card but swaps the link
 *  for its status note. No description: the gallery is an index — the long
 *  form stays on the listing's own page. */
export const renderGalleryCard = cardRenderer(
  ({ info, childStateOf, dateFilter, siteText }) => {
    const { listing } = info;
    const dateState = cardDateState(info, dateFilter);
    const cta = renderListingCardCta(
      info,
      childStateOf(listing.id),
      dateState,
      siteText,
    );
    const body = cardInner({
      detailHtml: galleryDetailHtml(listing),
      imageHtml: galleryCardImageHtml(listing),
      name: listing.name,
    });
    const dateQuery =
      cta.bookable && dateState.kind === "serves"
        ? `?date=${encodeURIComponent(dateState.date)}`
        : "";
    const html = cta.bookable
      ? `<a class="card" href="/ticket/${escapeHtml(listing.slug)}${dateQuery}">${body}</a>`
      : `<div class="card">${body}${cta.html}</div>`;
    return { html, unavailable: cta.unavailable };
  },
);

/** Render one group card (same style as a listing card). A package that is
 *  sold out for the searched date shows the red "Sold Out" badge inside
 *  `.prose` instead of a failing Book link. */
export const renderGroupCard = (
  group: Group,
  soldOut: boolean,
  siteText: string,
): string => {
  const descriptionHtml = group.description
    ? renderMarkdown(group.description)
    : "";
  if (soldOut) {
    return `<div class="prose"><h2>${escapeHtml(
      group.name,
    )}</h2>${descriptionHtml}${statusBadgeParagraph(
      t("public.sold_out"),
    )}</div>`;
  }
  const linkHtml = isReadOnly()
    ? `<p><strong>${t("public.registration_closed")}</strong></p>`
    : `<p><a class="btn" href="/ticket/${escapeHtml(
        group.slug,
      )}">${bookingButtonText("", siteText, t("public.book_now"))}</a></p>`;

  return `<div class="prose"><h2>${escapeHtml(
    group.name,
  )}</h2>${descriptionHtml}</div>${linkHtml}`;
};

/** Render one group as a gallery card in card display mode. Bookable groups
 *  link the whole card to `/ticket/<slug>`. Sold-out packages and read-only
 *  sites show their status note inside the card instead. */
export const renderGroupGalleryCard = (
  group: Group,
  soldOut: boolean,
  image?: ItemImageColumns,
): string => {
  const body = cardInner({
    detailHtml: "",
    imageHtml: galleryCardImageHtml(image),
    name: group.name,
  });
  if (soldOut) {
    return `<div class="card">${body}${statusBadgeParagraph(t("public.sold_out"))}</div>`;
  }
  if (isReadOnly()) {
    return `<div class="card">${body}<p><strong>${t("public.registration_closed")}</strong></p></div>`;
  }
  return `<a class="card" href="/ticket/${escapeHtml(group.slug)}">${body}</a>`;
};
