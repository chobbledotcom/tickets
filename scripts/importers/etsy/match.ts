/** The pure decision that links one Etsy listing to a site listing.
 *
 *  An External Source link is authoritative. A manual mapping comes next. A
 *  single exact name match comes after that, then one clear fuzzy match. Two
 *  equal candidates are the operator's to separate.
 */

import { matchKey } from "#shared/keys.ts";

export type ListingRef = { readonly id: number; readonly name: string };

export type ListingChoice =
  | { readonly kind: "linked"; readonly listing: ListingRef }
  | { readonly kind: "manual"; readonly listing: ListingRef }
  | { readonly kind: "exact"; readonly listing: ListingRef }
  | {
      readonly kind: "fuzzy";
      readonly listing: ListingRef;
      readonly score: number;
    }
  | { readonly kind: "create" }
  | { readonly kind: "broken-link"; readonly linkId: number }
  | { readonly kind: "manual-missing"; readonly listingId: number }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly ListingRef[];
    }
  | { readonly kind: "no-title" };

/** Filler words that do not name a product in an Etsy title. */
const GENERIC: Readonly<Record<string, true>> = Object.fromEntries(
  `spa gift box hamper set care self pamper for her him them mum mother
   sister friend wife girlfriend women ladies lady personalised personalized
   handmade natural organic vegan luxury beauty bath body products xmas
   christmas birthday unique thoughtful best selling listing new sale`
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => [word, true] as const),
);

/** A clean listing name. The first title segment names the product; when that
 *  segment is all filler, the first distinctive later segment leads it. */
export const cleanListingName = (title: string): string => {
  const segments = title
    .split("|")
    .map((segment) => segment.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const first = segments[0] ?? "";
  if (first === "") return "";
  const firstTokens = first.toLowerCase().split(/\s+/);
  if (firstTokens.some((token) => GENERIC[token] !== true)) return first;
  const later = segments.slice(1).find((segment) =>
    segment
      .toLowerCase()
      .split(/\s+/)
      .some((token) => token.length > 2 && GENERIC[token] !== true),
  );
  return later === undefined
    ? first
    : `${later} ${first}`.replace(/\s+/g, " ").trim();
};

/** The lowercase words of a text, with punctuation removed. */
const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

/** The adjacent letter pairs of a text. */
const letterPairs = (text: string): string[] => {
  const letters = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return Array.from({ length: Math.max(0, letters.length - 1) }, (_, index) =>
    letters.slice(index, index + 2),
  );
};

/** How many times each pair appears. */
const countsOf = (pairs: readonly string[]): Map<string, number> =>
  pairs.reduce((counts, pair) => {
    // single-assignment-ignore: The count records each pair once.
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
    return counts;
  }, new Map<string, number>());

/** The number of pairs that appear in both lists, each occurrence once. */
const sharedPairs = (
  left: readonly string[],
  right: readonly string[],
): number => {
  const rightCounts = countsOf(right);
  return [...countsOf(left)].reduce(
    (sum, [pair, count]) => sum + Math.min(count, rightCounts.get(pair) ?? 0),
    0,
  );
};

/** The Dice score of two texts, over their adjacent letter pairs. */
export const diceScore = (left: string, right: string): number => {
  const [leftPairs, rightPairs] = [letterPairs(left), letterPairs(right)];
  const total = leftPairs.length + rightPairs.length;
  if (total === 0) return 1;
  return (2 * sharedPairs(leftPairs, rightPairs)) / total;
};

/** The Jaccard score of two texts, over their words. */
export const jaccardScore = (left: string, right: string): number => {
  const leftWords = new Set(words(left));
  const rightWords = new Set(words(right));
  if (leftWords.size + rightWords.size === 0) return 1;
  const shared = [...leftWords].filter((word) => rightWords.has(word)).length;
  return shared / (leftWords.size + rightWords.size - shared);
};

/** One sighting of an Etsy listing in a site name. */
export const scoreListing = (siteName: string, etsyTitle: string): number => {
  const [lead = ""] = etsyTitle.split("|");
  return Math.max(
    0.95 * diceScore(siteName, lead),
    jaccardScore(siteName, etsyTitle),
  );
};

/** A clear winner beats the runner-up by this much. A closer pair is
 *  ambiguous, because the operator must choose. */
const AMBIGUITY_MARGIN = 0.02;

export type ListingChoiceInput = {
  readonly fuzzy: boolean;
  readonly linkedId: number | null;
  readonly listings: readonly ListingRef[];
  readonly manualId: number | null;
  readonly minScore: number;
  readonly title: string;
};

/** The choice two or more exact names make, or one exact name makes. A
 *  missing exact name returns null. */
const exactChoice = (
  listings: readonly ListingRef[],
  clean: string,
): ListingChoice | null => {
  const exact = listings.filter(
    (listing) => matchKey(listing.name) === matchKey(clean),
  );
  if (exact.length > 1) return { candidates: exact, kind: "ambiguous" };
  const [only] = exact;
  return only === undefined ? null : { kind: "exact", listing: only };
};

/** The best fuzzy match, or a create when the best is too weak or tied. */
const fuzzyChoice = (
  listings: readonly ListingRef[],
  title: string,
  minScore: number,
): ListingChoice => {
  const scored = listings
    .map((listing) => ({ listing, score: scoreListing(listing.name, title) }))
    .toSorted((left, right) => right.score - left.score);
  const best = scored[0];
  if (best === undefined || best.score < minScore) return { kind: "create" };
  const runnerUp = scored[1];
  if (
    runnerUp !== undefined &&
    best.score - runnerUp.score < AMBIGUITY_MARGIN
  ) {
    return {
      candidates: [best.listing, runnerUp.listing],
      kind: "ambiguous",
    };
  }
  return { kind: "fuzzy", listing: best.listing, score: best.score };
};

type TargetKind = "linked" | "manual";

const targetChoice = (
  listings: readonly ListingRef[],
  kind: TargetKind,
  id: number,
): ListingChoice => {
  const listing = listings.find((candidate) => candidate.id === id);
  if (listing !== undefined) return { kind, listing };
  return kind === "linked"
    ? { kind: "broken-link", linkId: id }
    : { kind: "manual-missing", listingId: id };
};

/** Choose the site listing for one Etsy row. */
export const chooseListing = ({
  fuzzy,
  linkedId,
  listings,
  manualId,
  minScore,
  title,
}: ListingChoiceInput): ListingChoice => {
  if (title.trim() === "") return { kind: "no-title" };
  if (linkedId !== null) return targetChoice(listings, "linked", linkedId);
  if (manualId !== null) return targetChoice(listings, "manual", manualId);
  const exact = exactChoice(listings, cleanListingName(title));
  if (exact !== null) return exact;
  return fuzzy ? fuzzyChoice(listings, title, minScore) : { kind: "create" };
};
