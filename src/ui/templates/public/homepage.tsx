// effects: pure
/** Public listings page shell (prose list or gallery grid). */

import type { TicketListing } from "#booking/model.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { ListingAttributesById } from "#features/attributes/db.ts";
import { joinStrings, partition } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { CARD_GRID_CLASS } from "#templates/components/card.tsx";
import type { Group, ItemImageColumns } from "#types";
import {
  type ChildCardState,
  type DailyDateFilter,
  type RenderedCard,
  renderGalleryCard,
  renderGroupCard,
  renderListingCard,
} from "./listing-cards.tsx";
import {
  PackagesSection,
  type PublicNavProps,
  publicIntroPage,
} from "./shared.tsx";

const renderDateFilter = (
  filter: DailyDateFilter,
  actionPath: string,
): string => {
  const safePath = escapeHtml(actionPath);
  const clear = filter.date
    ? ` <a href="${safePath}">${t("public.date_filter.show_all")}</a>`
    : "";
  return `<form method="get" action="${safePath}" class="listings-date-filter">
    <label for="listings-date">${t("public.date_filter.label")}</label>
    <input type="date" id="listings-date" name="date" value="${escapeHtml(
      filter.date ?? "",
    )}" />
    <button type="submit">${t("public.date_filter.search")}</button>${clear}
  </form>`;
};

/** What a caller adds to the listings page (title, intro, heading override,
 *  and date-filter action). */
export type HomepageView = {
  dateFilterPath?: string;
  groupImages?: ReadonlyMap<number, ItemImageColumns> | undefined;
  hideListingsHeading?: boolean;
  introText?: string;
  title?: string;
};

const showListingsHeading = (view: HomepageView): boolean =>
  !view.hideListingsHeading && !view.introText;

const cardList = (cardsHtml: string, galleryView: boolean): JSX.Element =>
  galleryView ? (
    <div class={CARD_GRID_CLASS}>
      <Raw html={cardsHtml} />
    </div>
  ) : (
    <Raw html={cardsHtml} />
  );

/** One card in the main listings section: a regular group or an individual
 *  listing, already ordered in catalog order. */
export type CatalogCardItem =
  | { readonly kind: "group"; readonly group: Group }
  | { readonly kind: "listing"; readonly listing: TicketListing };

/** Public listings page (text list or gallery cards when `galleryView` is on). */
export const homepagePage = (
  entries: readonly CatalogCardItem[],
  websiteTitle: string,
  packages: Group[],
  childStateOf: (id: number) => ChildCardState,
  dateFilter: DailyDateFilter | null,
  nav: PublicNavProps,
  soldOutPackageIds: ReadonlySet<number>,
  requestedDate: string | null,
  attributesByListing: ListingAttributesById,
  galleryView = false,
  view: HomepageView = {},
): string => {
  const renderPage = publicIntroPage(
    view.title ?? t("terms.listings"),
    websiteTitle,
    nav,
    view.introText,
  );

  if (entries.length === 0 && packages.length === 0) {
    return renderPage(
      <p>
        <em>{t("public.no_listings_listed")}</em>
      </p>,
    );
  }

  // Packages sell as bundles, so they lead the page under their own heading.
  // Regular groups and individual listings follow interleaved in catalog order.
  const siteText = settingsRead.listingDefaults.bookNowText ?? "";
  const renderGroupCards = (gs: Group[]): string =>
    joinStrings(
      gs.map((g) =>
        renderGroupCard(
          g,
          soldOutPackageIds.has(g.id),
          siteText,
          galleryView,
          view.groupImages?.get(g.id),
        ),
      ),
    );

  // Date search splits the page into available and unavailable sections only
  // once a date is chosen. Without a date, every card stays in one combined
  // list. The split keys off `requestedDate`, not `dateFilter`. The
  // `dateFilter` value is null when no standalone daily card needs the form,
  // even when a package's daily members are sold out.
  const keepTogether = <T,>(items: T[]): [T[], T[]] => [items, []];
  const [availablePackages, unavailablePackages] = (
    requestedDate === null
      ? keepTogether
      : partition((g: Group) => !soldOutPackageIds.has(g.id))
  )(packages);
  const renderCard = galleryView
    ? renderGalleryCard(childStateOf, dateFilter, attributesByListing, siteText)
    : renderListingCard(
        childStateOf,
        dateFilter,
        attributesByListing,
        siteText,
      );
  const entryCards = entries.map(
    (entry): RenderedCard =>
      entry.kind === "group"
        ? {
            html: renderGroupCard(
              entry.group,
              false,
              siteText,
              galleryView,
              view.groupImages?.get(entry.group.id),
            ),
            unavailable: false,
          }
        : renderCard(entry.listing),
  );
  const [availableCards, unavailableCards] = (
    requestedDate === null
      ? keepTogether
      : partition((card: RenderedCard) => !card.unavailable)
  )(entryCards);
  const cardsHtml = (cards: RenderedCard[]): string =>
    joinStrings(cards.map((card) => card.html));
  const hasUnavailableSection =
    unavailablePackages.length > 0 || unavailableCards.length > 0;

  return renderPage(
    <>
      {dateFilter !== null && (
        <Raw
          html={renderDateFilter(
            dateFilter,
            view.dateFilterPath ?? "/listings",
          )}
        />
      )}
      <PackagesSection groups={availablePackages}>
        {cardList(renderGroupCards(availablePackages), galleryView)}
      </PackagesSection>
      {showListingsHeading(view) && (
        <h2>{t("public.all_bookable_listings")}</h2>
      )}
      {cardList(cardsHtml(availableCards), galleryView)}
      {hasUnavailableSection && (
        <>
          <h2>{t("public.date_filter.unavailable_heading")}</h2>
          {cardList(
            `${renderGroupCards(unavailablePackages)}${cardsHtml(unavailableCards)}`,
            galleryView,
          )}
        </>
      )}
    </>,
  );
};
