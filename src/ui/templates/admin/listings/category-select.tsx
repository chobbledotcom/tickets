// effects: pure
/** The category checkboxes on the listing form. */

import { t } from "#i18n";
import { categoryLabel, categoryTree } from "#shared/category-tree.ts";
import {
  CheckboxFieldset,
  IdCheckboxLabel,
} from "#templates/components/aggregate-sections.tsx";
import type { Category } from "#types";

export const ListingCategorySelect = ({
  categories,
  selectedIds,
}: {
  categories: readonly Category[];
  selectedIds: readonly number[];
}): JSX.Element => {
  const tree = categoryTree(categories);
  if (tree.length === 0) {
    return (
      <p>
        <small>{t("listings_table.category_none")}</small>
      </p>
    );
  }
  const checkedIds = new Set(selectedIds);
  return (
    <CheckboxFieldset
      className="listing-category-fieldset"
      hint={t("listings_table.category_hint")}
      legend={t("terms.categories")}
    >
      <div class="checkboxes">
        {tree.map(({ category, depth }) => (
          <IdCheckboxLabel
            checkedIds={checkedIds}
            id={category.id}
            label={categoryLabel(depth, category.name)}
            name="categoryIds"
          />
        ))}
      </div>
    </CheckboxFieldset>
  );
};
