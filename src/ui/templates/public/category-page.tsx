// effects: pure
/** One public category page: its description and child categories above its
 *  listing cards. */

import type { TicketListing } from "#booking/model.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { ItemList } from "#templates/components/item-list.tsx";
import type { Category, Group, ItemImageColumns } from "#types";
import { homepagePage } from "./homepage.tsx";
import type { ChildCardState, DailyDateFilter } from "./listing-cards.tsx";
import type { PublicNavProps } from "./shared.tsx";

const CategoryIntro = ({
  category,
  childCategories,
}: {
  category: Category;
  childCategories: readonly Category[];
}): JSX.Element | null =>
  category.description === "" && childCategories.length === 0 ? null : (
    <div class="prose">
      {category.description !== "" && (
        <Raw html={renderMarkdown(category.description)} />
      )}
      {childCategories.length > 0 && (
        <>
          <h2>{t("public.category.subcategories")}</h2>
          <ItemList
            items={childCategories}
            render={(child) => (
              <a href={`/category/${child.slug}`}>{child.name}</a>
            )}
          />
        </>
      )}
    </div>
  );

export const categoryPage = ({
  attributesByListing,
  category,
  childCategories,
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
  childCategories: readonly Category[];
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
      beforeListings: (
        <CategoryIntro category={category} childCategories={childCategories} />
      ),
      dateFilterPath: `/category/${category.slug}`,
      groupImages: groupView.images,
      hideListingsHeading: true,
      hideWebsiteHeading: true,
      title: category.name,
    },
  );
