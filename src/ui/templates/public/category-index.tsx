// effects: pure
/** The category index below the default listings heading: every category in
 *  tree order, each a button linking to its public page. */

import { t } from "#i18n";
import { categoryIndent, categoryTree } from "#shared/category-tree.ts";
import { ItemList } from "#templates/components/item-list.tsx";
import type { Category } from "#types";

export const CategoryIndex = ({
  categories,
}: {
  categories: readonly Category[];
}): JSX.Element | null => {
  const tree = categoryTree(categories);
  return tree.length === 0 ? null : (
    <nav aria-label={t("public.categories")} class="category-index">
      <ItemList
        items={tree}
        render={({ category, depth }) => (
          <a class="btn outline" href={`/category/${category.slug}`}>
            {categoryIndent(depth)}
            {category.name}
          </a>
        )}
      />
    </nav>
  );
};
