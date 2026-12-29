// effects: pure
/**
 * Group selector for listing forms (only shown when groups exist)
 */

import { t } from "#i18n";
import { ItemCheckboxList } from "#templates/components/aggregate-sections.tsx";
import type { Group } from "#types";

interface ListingGroupSelectProps {
  groups: Group[];
  selectedGroupIds: number[];
}

/** Group membership editor on the listing form: a checkbox per group. A
 * listing can belong to several groups at once (the listing-side mirror of the
 * group form's listing checkboxes). Membership is written to group_listings. */
export const ListingGroupSelect = ({
  groups,
  selectedGroupIds,
}: ListingGroupSelectProps): JSX.Element | null => {
  if (groups.length === 0) return null;
  const selected = new Set(selectedGroupIds);

  return (
    <fieldset class="checkboxes">
      <legend>{t("terms.group")}</legend>
      <ItemCheckboxList checkedIds={selected} items={groups} name="groupIds" />
    </fieldset>
  );
};
