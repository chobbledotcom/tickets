/** Group the link targets a page offers into the checkbox rows the shared
 *  "Linked items" component renders. One group for each kind, in the schema's
 *  order. A new kind is a compile error here rather than a silent fallthrough.
 */

import { t } from "#i18n";
import {
  type ItemLinkOption,
  ItemLinkTypeSchema,
} from "#shared/item-links/target.ts";
import {
  type LinkedItemGroup,
  LinkedItemsCheckboxes,
} from "#templates/components/linked-items.tsx";

const itemLinkTypeLabels = (): Record<ItemLinkOption["type"], string> => ({
  group: t("terms.groups"),
  listing: t("terms.listings"),
  news: t("nav.site.news"),
  page: t("nav.site.pages"),
});

/** One linked-item group for each kind of record a link can name. */
export const itemLinkGroups = (
  options: readonly ItemLinkOption[],
  selected: ReadonlySet<string>,
): LinkedItemGroup[] => {
  const labels = itemLinkTypeLabels();
  return ItemLinkTypeSchema.options.map((type) => ({
    label: labels[type],
    options: options
      .filter((option) => option.type === type)
      .map((option) => {
        const value = `${option.type}:${option.id}`;
        return {
          active: option.active,
          checked: selected.has(value),
          label: option.label,
          value,
        };
      }),
  }));
};

/** The link checkboxes one record's form shows. */
export const ItemLinkCheckboxes = ({
  links,
  name,
}: {
  links: {
    options: readonly ItemLinkOption[];
    selected: ReadonlySet<string>;
  };
  name: string;
}): JSX.Element => {
  const groups = itemLinkGroups(links.options, links.selected);
  return <LinkedItemsCheckboxes groups={groups} name={name} />;
};
