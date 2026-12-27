// effects: pure
/** A labelled bar of filter links that sits above a table: "Showing: All /
 *  Standard / Daily". The active option is bold and underlined. The rest are
 *  links. One component for every list page, so the stock, listings, and
 *  attendee bars render identical markup. */

import {
  type AttributeFilterGroup,
  attributeFilterBarOptions,
  type SelectedAttributeFilters,
} from "#features/attributes/filter.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { type FilterBarOption, renderFilterBar } from "#shared/filter-bar.ts";

/** The bar's label, or null for a bar whose options name themselves. */
export type FilterBarProps = {
  readonly label: string | null;
  readonly options: readonly FilterBarOption[];
};

/** Render one filter bar. */
export const FilterBar = ({ label, options }: FilterBarProps): JSX.Element => (
  <Raw html={renderFilterBar(label, options)} />
);

/** One filter bar per attribute group, each named by the group and linking
 *  through `hrefFor`. */
export const AttributeFilterBars = ({
  groups,
  active,
  hrefFor,
}: {
  readonly groups: readonly AttributeFilterGroup[];
  readonly active: SelectedAttributeFilters;
  readonly hrefFor: (attributeId: number, optionId: number | null) => string;
}): JSX.Element => (
  <>
    {groups.map((group) => (
      <FilterBar
        label={group.name}
        options={attributeFilterBarOptions(group, active, hrefFor)}
      />
    ))}
  </>
);
