/** The pure Etsy review links: the records one review names, and the legacy
 *  reviews that the old importer saved before the review source existed. */

import { firstDuplicateBy } from "#scripts/fp.ts";
import type { LegacyLinkInput } from "#scripts/importers/reviews/dataset.ts";
import { etsyReviewId } from "#scripts/importers/reviews/urls.ts";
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

export type LegacyCandidate = {
  readonly externalId: string;
  readonly reviewId: number;
};

/** The saved Etsy reviews that have no source link yet. */
export const legacyCandidates = (
  reviews: LegacyLinkInput["reviews"],
  links: LegacyLinkInput["links"],
): readonly LegacyCandidate[] => {
  const externalIds = new Set(
    links.flatMap((link) =>
      link.external_id === null ? [] : [link.external_id],
    ),
  );
  const reviewIds = new Set(
    links
      .filter((link) => link.link_type === "review")
      .map((link) => link.link_id),
  );
  const candidates = reviews.flatMap((review) => {
    const externalId = review.url === null ? null : etsyReviewId(review.url);
    return externalId === null ||
      externalIds.has(externalId) ||
      reviewIds.has(review.id)
      ? []
      : [{ externalId, reviewId: review.id }];
  });
  const duplicate = firstDuplicateBy(
    ({ externalId }: LegacyCandidate) => externalId,
  )(candidates);
  if (duplicate !== undefined) {
    throw new Error(
      `More than one review uses Etsy review ${duplicate}. Keep one.`,
    );
  }
  return candidates;
};
