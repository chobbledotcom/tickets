/** Pick the records one Etsy review links to. The reviewed listing and the
 *  groups that contain it always link. A page or news post links when its
 *  shown name appears in the review text or the purchased item title. */

import type {
  ItemLinkOption,
  ItemLinkTarget,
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
        (option.type === "page" || option.type === "news") &&
        option.label.trim().length >= 4 &&
        haystack.includes(words(option.label)),
    )
    .map((option) => ({ id: option.id, kind: option.type }));
};

/** The targets for one review, with one entry for each kind and id. */
export const reviewLinkTargets = ({
  groupIds,
  listingId,
  options,
  text,
}: ReviewLinkFacts): ItemLinkTarget[] => {
  const targets = [
    ...(listingId === null
      ? []
      : [{ id: listingId, kind: "listing" as const }]),
    ...groupIds.map((id) => ({ id, kind: "group" as const })),
    ...namedContent(options, text),
  ];
  const keys = targets.map((target) => `${target.kind}:${target.id}`);
  return targets.filter(
    (_target, index) => keys.indexOf(keys[index] ?? "") === index,
  );
};
