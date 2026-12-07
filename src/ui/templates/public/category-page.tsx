// effects: pure
/** One public category page: its description and child categories above its
 *  listing cards. */

import type { TicketListing } from "#booking/model.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { ItemList } from "#templates/components/item-list.tsx";
import type { Category } from "#types";
import { type ChildCardState, homepagePage } from "./homepage.tsx";
import type { PublicNavProps } from "./shared.tsx";

const CategoryIntro = ({
  category,
  childCategories,
}: {
  category: Category;
  childCategories: readonly Category[];
}): JSX.Element => (
  <div class="prose">
    <h1>{category.name}</h1>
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
  galleryView,
  listings,
  nav,
  websiteTitle,
}: {
  attributesByListing: ListingAttributesById;
  category: Category;
  childCategories: readonly Category[];
  childStateOf: (id: number) => ChildCardState;
  galleryView: boolean;
  listings: TicketListing[];
  nav: PublicNavProps;
  websiteTitle: string;
}): string =>
  homepagePage(
    listings,
    websiteTitle,
    [],
    childStateOf,
    null,
    nav,
    new Set<number>(),
    null,
    attributesByListing,
    galleryView,
    {
      beforeListings: (
        <CategoryIntro category={category} childCategories={childCategories} />
      ),
      title: category.name,
    },
  );
