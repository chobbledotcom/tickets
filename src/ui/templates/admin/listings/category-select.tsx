// effects: pure
/** The category checkboxes on the listing form, each with its order in that
 *  category. */

import { t } from "#i18n";
import { categoryIndent, categoryTree } from "#shared/category-tree.ts";
import type { ListingCategoryAssignment } from "#shared/records/listing-fields.ts";
import { CheckboxFieldset } from "#templates/components/aggregate-sections.tsx";
import type { Category } from "#types";

export const ListingCategorySelect = ({
  categories,
  selected,
}: {
  categories: readonly Category[];
  selected: readonly ListingCategoryAssignment[];
}): JSX.Element => {
  const tree = categoryTree(categories);
  const orders = new Map(
    selected.map((assignment) => [assignment.categoryId, assignment.sortOrder]),
  );
  if (tree.length === 0) {
    return (
      <CheckboxFieldset
        className="checkboxes"
        hint={t("listings_table.category_none")}
        legend={t("terms.categories")}
      >
        {null}
      </CheckboxFieldset>
    );
  }
  return (
    <CheckboxFieldset
      className="checkboxes"
      hint={t("listings_table.category_hint")}
      legend={t("terms.categories")}
    >
      {tree.map(({ category, depth }) => (
        <div>
          <label>
            <input
              checked={orders.has(category.id)}
              name="categoryIds"
              type="checkbox"
              value={String(category.id)}
            />
            {categoryIndent(depth)}
            {category.name}
          </label>{" "}
          <label>
            {t("listings_table.category_order")}{" "}
            <input
              min="0"
              name={`categoryOrder${category.id}`}
              type="number"
              value={String(orders.get(category.id) ?? 0)}
            />
          </label>
        </div>
      ))}
    </CheckboxFieldset>
  );
};
