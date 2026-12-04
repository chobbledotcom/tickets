/** Adapt item link choices to the shared checkbox layouts. */

import { mapNotNullish } from "#fp";
import { t } from "#i18n";
import {
  type ItemLinkOption,
  type ItemLinkType,
  ItemLinkTypeSchema,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import {
  type LinkedItemGroup,
  LinkedItemsCheckboxes,
  LinkedItemsGrid,
  type LinkedItemsGridLabels,
} from "#templates/components/linked-items.tsx";

const linkKinds: Record<ItemLinkType, { label: string; gridOrder: number }> = {
  group: { gridOrder: 0, label: "terms.groups" },
  listing: { gridOrder: 2, label: "terms.listings" },
  news: { gridOrder: 3, label: "nav.site.news" },
  page: { gridOrder: 1, label: "nav.site.pages" },
};

const rowOrder = ItemLinkTypeSchema.options;
const gridOrder = rowOrder.toSorted(
  (left, right) => linkKinds[left].gridOrder - linkKinds[right].gridOrder,
);

export type ItemLinks = {
  options: readonly ItemLinkOption[];
  selected: ReadonlySet<string>;
};

const itemLinkGroups = (
  { options, selected }: ItemLinks,
  order: readonly ItemLinkType[],
): LinkedItemGroup[] => {
  const byType = Map.groupBy(options, (option) => option.type);
  const groupFor = (type: ItemLinkType): LinkedItemGroup | null => {
    const choices = byType.get(type);
    if (choices === undefined) return null;
    return {
      label: t(linkKinds[type].label),
      options: choices.map(({ active, id, label }) => {
        const value = itemLinkTargets.key({ id, kind: type });
        return { active, checked: selected.has(value), label, value };
      }),
    };
  };
  return mapNotNullish(groupFor)(order);
};

/** The labels every item-link grid shares. Only the heading and note keys
 *  differ. */
export const itemLinkGridLabels = (
  headingKey: string,
  noteKey: string,
): LinkedItemsGridLabels => ({
  heading: t(headingKey),
  more: (type) => t("linked_items.more", { type: type.toLowerCase() }),
  note: (count) => t(noteKey, { count }),
});

export const ItemLinkCheckboxes = ({
  empty,
  grid,
  links,
  name,
}: {
  empty: string;
  grid?: LinkedItemsGridLabels;
  links: ItemLinks;
  name: string;
}): JSX.Element => {
  if (links.options.length === 0) return <p>{empty}</p>;
  const order = grid === undefined ? rowOrder : gridOrder;
  const groups = itemLinkGroups(links, order);
  return grid === undefined ? (
    <LinkedItemsCheckboxes groups={groups} name={name} />
  ) : (
    <LinkedItemsGrid groups={groups} labels={grid} name={name} />
  );
};
