// effects: pure
/** Public listing and group cards (prose list and gallery grid layouts). */

import type { TicketListing } from "#booking/model.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { ListingAttributesById } from "#features/attributes/db.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { formatDatetimeLabel } from "#shared/dates/index.ts";
import { formatDateLabel } from "#shared/dates/labels.ts";
import { renderMarkdown } from "#shared/markdown/index.ts";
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
 *  A live link supplies the text button or the gallery card's address. */
type CardCta =
  | { kind: "link"; href: string; label: string; unavailable: false }
  | {
      kind: "status";
      html: string;
      insideProse: boolean;
      unavailable: boolean;
    };

/** The two prose-Badge failure states share one shape. */
const unavailableBadgeCta = (message: string): CardCta => ({
  html: statusBadgeParagraph(message),
  insideProse: true,
  kind: "status",
  unavailable: true,
});

/** Other status notes sit after the prose block. */
const plainCta = (html: string, unavailable: boolean): CardCta => ({
  html,
  insideProse: false,
  kind: "status",
  unavailable,
});

const bookingStatusOrNull = (
  soldOut: boolean,
  closed: boolean,
): CardCta | null => {
  if (soldOut) return unavailableBadgeCta(t("public.sold_out"));
  return closed || isReadOnly()
    ? plainCta(
        `<p><strong>${t("public.registration_closed")}</strong></p>`,
        true,
      )
    : null;
};

const bookingLink = (slug: string, label: string, date = ""): CardCta => ({
  href: `/ticket/${escapeHtml(slug)}${date ? `?date=${encodeURIComponent(date)}` : ""}`,
  kind: "link",
  label,
  unavailable: false,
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
  const status = bookingStatusOrNull(isSoldOut, isClosed);
  if (status) return status;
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
  return bookingLink(
    listing.slug,
    bookLabel,
    dateState.kind === "serves" ? dateState.date : "",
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

const proseCard = (name: string, details: string, cta: CardCta): string => {
  const action =
    cta.kind === "link"
      ? `<p><a class="btn" href="${cta.href}">${cta.label}</a></p>`
      : cta.html;
  const inside = cta.kind === "status" && cta.insideProse;
  return `<div class="prose"><h2>${escapeHtml(name)}</h2>${details}${inside ? action : ""}</div>${inside ? "" : action}`;
};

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

    return {
      html: proseCard(
        listing.name,
        linesHtml + descriptionHtml + attributesHtml,
        cta,
      ),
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
const galleryCardImageHtml = (image?: ItemImageColumns): string =>
  image?.imageUrl
    ? renderListingImage(image, "card-image", { thumb: true })
    : renderListingImage(
        { imageThumbUrl: "", imageUrl: settingsRead.headerImageUrl },
        "card-image card-image-placeholder",
      );

const galleryCard = (
  name: string,
  detailHtml: string,
  image: ItemImageColumns | undefined,
  cta: CardCta,
): string => {
  const body = cardInner({
    detailHtml,
    imageHtml: galleryCardImageHtml(image),
    name,
  });
  return cta.kind === "link"
    ? `<a class="card" href="${cta.href}">${body}</a>`
    : `<div class="card">${body}${cta.html}</div>`;
};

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
    return {
      html: galleryCard(listing.name, galleryDetailHtml(listing), listing, cta),
      unavailable: cta.unavailable,
    };
  },
);

/** Render one group card (same style as a listing card). A package that is
 *  sold out for the searched date shows the red "Sold Out" badge inside
 *  `.prose` instead of a failing Book link. */
export const renderGroupCard = (
  group: Group,
  soldOut: boolean,
  siteText: string,
  galleryView: boolean,
  image?: ItemImageColumns,
): string => {
  const cta =
    bookingStatusOrNull(soldOut, false) ??
    bookingLink(
      group.slug,
      bookingButtonText("", siteText, t("public.book_now")),
    );
  if (galleryView) return galleryCard(group.name, "", image, cta);
  const descriptionHtml = group.description
    ? renderMarkdown(group.description)
    : "";
  return proseCard(group.name, descriptionHtml, cta);
};
