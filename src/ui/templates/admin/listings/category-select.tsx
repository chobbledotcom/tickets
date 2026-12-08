// effects: pure
/** The category checkboxes on the listing form. */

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
  const selectedIds = new Set(
    selected.map((assignment) => assignment.categoryId),
  );
  return (
    <CheckboxFieldset
      className="checkboxes"
      hint={t("listings_table.category_hint")}
      legend={t("terms.categories")}
    >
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
    </CheckboxFieldset>
  );
};
