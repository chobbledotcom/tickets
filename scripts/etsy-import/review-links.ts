/** Pick the records one Etsy review links to. The reviewed listing and the
 *  groups that contain it always link. A page or news post links when its
 *  shown name appears in the review text or the purchased item title. */

import {
  type ItemLinkOption,
  type ItemLinkTarget,
  isSiteContentItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";

export type ReviewLinkFacts = {
  readonly groupIds: readonly number[];
  readonly listingId: number | null;
  readonly options: readonly ItemLinkOption[];
  readonly text: string;
};

const words = (text: string): string =>
  text.toLowerCase().replace(/\s+/g, " ").trim();

/** The page and news options whose names the text names. A name shorter than
 *  four letters is too common to use as a match. */
const namedContent = (
  options: readonly ItemLinkOption[],
  text: string,
): ItemLinkTarget[] => {
  const haystack = words(text);
  return options
    .filter(
      (option) =>
        isSiteContentItemLinkType(option.type) &&
        option.label.trim().length >= 4 &&
        haystack.includes(words(option.label)),
    )
    .map((option) => itemLinkTargets.of(option.type)(option.id));
};

/** The targets for one review, with one entry for each kind and id. */
export const reviewLinkTargets = ({
  groupIds,
  listingId,
  options,
  text,
}: ReviewLinkFacts): ItemLinkTarget[] => {
  const targets = [
    ...(listingId === null ? [] : [itemLinkTargets.of("listing")(listingId)]),
    ...groupIds.map(itemLinkTargets.of("group")),
    ...namedContent(options, text),
  ];
  return itemLinkTargets.unique(targets);
};
