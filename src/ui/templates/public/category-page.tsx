// effects: pure
/** One public category page: its description above its listing cards. */

import type { TicketListing } from "#booking/model.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import type { Category, Group, ItemImageColumns } from "#types";
import { homepagePage } from "./homepage.tsx";
import type { ChildCardState, DailyDateFilter } from "./listing-cards.tsx";
import type { PublicNavProps } from "./shared.tsx";

export const categoryPage = ({
  attributesByListing,
  category,
  childStateOf,
  dateFilter,
  galleryView,
  groupView,
  listings,
  nav,
  requestedDate,
  websiteTitle,
}: {
  attributesByListing: ListingAttributesById;
  category: Category;
  childStateOf: (id: number) => ChildCardState;
  dateFilter: DailyDateFilter | null;
  galleryView: boolean;
  groupView: {
    groups: Group[];
    images?: ReadonlyMap<number, ItemImageColumns> | undefined;
    soldOutPackageIds: ReadonlySet<number>;
  };
  listings: TicketListing[];
  nav: PublicNavProps;
  requestedDate: string | null;
  websiteTitle: string;
}): string =>
  homepagePage(
    listings,
    websiteTitle,
    groupView.groups,
    childStateOf,
    dateFilter,
    nav,
    groupView.soldOutPackageIds,
    requestedDate,
    attributesByListing,
    galleryView,
    {
      dateFilterPath: `/category/${category.slug}`,
      groupImages: groupView.images,
      hideListingsHeading: true,
      introText: category.description,
      title: category.name,
    },
  );
