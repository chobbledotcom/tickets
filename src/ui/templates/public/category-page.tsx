// effects: pure
/** One public category page: its description above its listing cards. */

import type { ListingAttributesById } from "#features/attributes/db.ts";
import type { Category, Group, ItemImageColumns } from "#types";
import { type CatalogCardItem, homepagePage } from "./homepage.tsx";
import type { ChildCardState, DailyDateFilter } from "./listing-cards.tsx";
import type { PublicNavProps } from "./shared.tsx";

export const categoryPage = ({
  attributesByListing,
  category,
  childStateOf,
  dateFilter,
  entries,
  galleryView,
  groupView,
  nav,
  requestedDate,
  websiteTitle,
}: {
  attributesByListing: ListingAttributesById;
  category: Category;
  childStateOf: (id: number) => ChildCardState;
  dateFilter: DailyDateFilter | null;
  entries: readonly CatalogCardItem[];
  galleryView: boolean;
  groupView: {
    images?: ReadonlyMap<number, ItemImageColumns> | undefined;
    packages: Group[];
    soldOutPackageIds: ReadonlySet<number>;
  };
  nav: PublicNavProps;
  requestedDate: string | null;
  websiteTitle: string;
}): string =>
  homepagePage(
    entries,
    websiteTitle,
    groupView.packages,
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
