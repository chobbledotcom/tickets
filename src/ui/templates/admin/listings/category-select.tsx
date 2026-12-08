// effects: pure
/** The category checkboxes on the listing form. */

import { t } from "#i18n";
import { categoryIndent, categoryTree } from "#shared/category-tree.ts";
import type { ListingCategoryAssignment } from "#shared/records/listing-fields.ts";
import type { Category } from "#types";

export const ListingCategorySelect = ({
  categories,
  selected,
}: {
  categories: readonly Category[];
  selected: readonly ListingCategoryAssignment[];
}): JSX.Element => {
  const tree = categoryTree(categories);
  if (tree.length === 0) {
    return (
      <p>
        <small>{t("listings_table.category_none")}</small>
      </p>
    );
  }
  const selectedIds = new Set(
    selected.map((assignment) => assignment.categoryId),
  );
  return (
    <fieldset class="listing-category-fieldset">
      <legend>{t("terms.categories")}</legend>
      <p>{t("listings_table.category_hint")}</p>
      <div class="checkboxes">
        {tree.map(({ category, depth }) => (
          <label>
            <input
              checked={selectedIds.has(category.id)}
              name="categoryIds"
              type="checkbox"
              value={String(category.id)}
            />
            {categoryIndent(depth)}
            {category.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
};
