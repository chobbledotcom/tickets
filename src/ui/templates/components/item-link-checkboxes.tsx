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
  type LinkedItemsHeading,
  type LinkedItemsMore,
  type LinkedItemsNote,
} from "#templates/components/linked-items.tsx";

const itemLinkTypeLabels = (): Record<ItemLinkOption["type"], string> => ({
  group: t("terms.groups"),
  listing: t("terms.listings"),
  news: t("nav.site.news"),
  page: t("nav.site.pages"),
});

/** One linked-item group for each kind of record a link can name, in the given
 *  order (the schema's order by default). */
export const itemLinkGroups = (
  options: readonly ItemLinkOption[],
  selected: ReadonlySet<string>,
  typeOrder: readonly ItemLinkOption["type"][] = ItemLinkTypeSchema.options,
): LinkedItemGroup[] => {
  const labels = itemLinkTypeLabels();
  return typeOrder.map((type) => ({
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
  heading,
  layout,
  links,
  more,
  name,
  note,
  typeOrder,
}: {
  /** Override the default "Linked …" heading wording. */
  heading?: LinkedItemsHeading | undefined;
  layout?: "rows" | "grid" | undefined;
  /** In the grid layout, show this many options per type. */
  more?: LinkedItemsMore | undefined;
  /** Rendered below the grid heading. */
  note?: LinkedItemsNote | undefined;
  /** The order the type groups render in. */
  typeOrder?: readonly ItemLinkOption["type"][] | undefined;
  links: {
    options: readonly ItemLinkOption[];
    selected: ReadonlySet<string>;
  };
  name: string;
}): JSX.Element => {
  const groups = itemLinkGroups(links.options, links.selected, typeOrder);
  return (
    <LinkedItemsCheckboxes
      groups={groups}
      heading={heading}
      layout={layout}
      more={more}
      name={name}
      note={note}
    />
  );
};
