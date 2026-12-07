// effects: pure
/** The category index above the default listings page: every category in
 *  tree order, each linking to its public page. */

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
    <nav class="category-index">
      <h2>{t("public.categories")}</h2>
      <ItemList
        items={tree}
        render={({ category, depth }) => (
          <a href={`/category/${category.slug}`}>
            {categoryIndent(depth)}
            {category.name}
          </a>
        )}
      />
    </nav>
  );
};
