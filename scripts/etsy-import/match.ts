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
const GENERIC = new Set(
  `spa gift box hamper set care self pamper for her him them mum mother
   sister friend wife girlfriend women ladies lady personalised personalized
   handmade natural organic vegan luxury beauty bath body products xmas
   christmas birthday unique thoughtful best selling listing new sale`
    .split(/\s+/)
    .filter(Boolean),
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
  if (firstTokens.some((token) => !GENERIC.has(token))) return first;
  const later = segments.slice(1).find((segment) =>
    segment
      .toLowerCase()
      .split(/\s+/)
      .some((token) => token.length > 2 && !GENERIC.has(token)),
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

/** The Dice score of two texts, over their adjacent letter pairs. */
export const diceScore = (left: string, right: string): number => {
  const pairs = (text: string): string[] => {
    const clean = text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const result: string[] = [];
    // single-assignment-ignore: The pair walk reads adjacent letters once.
    for (let index = 0; index < clean.length - 1; index += 1) {
      result.push(clean.slice(index, index + 2)); // single-assignment-ignore: The pair list grows in letter order.
    }
    return result;
  };
  const leftPairs = pairs(left);
  const rightPairs = pairs(right);
  const total = leftPairs.length + rightPairs.length;
  if (total === 0) return 1;
  let shared = 0; // single-assignment-ignore: The score counts shared pairs once.
  for (const pair of leftPairs) {
    const index = rightPairs.indexOf(pair);
    if (index >= 0) {
      shared += 1; // single-assignment-ignore: The score counts shared pairs once.
      rightPairs.splice(index, 1); // single-assignment-ignore: The score takes each matching pair once.
    }
  }
  return (2 * shared) / total;
};

/** The Jaccard score of two texts, over their words. */
export const jaccardScore = (left: string, right: string): number => {
  const leftWords = new Set(words(left));
  const rightWords = new Set(words(right));
  if (leftWords.size + rightWords.size === 0) return 1;
  let shared = 0; // single-assignment-ignore: The score counts shared pairs once.
  for (const word of leftWords) {
    if (rightWords.has(word)) shared += 1; // single-assignment-ignore: The score counts shared words once.
  }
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

const byId = (
  listings: readonly ListingRef[],
  id: number,
): ListingRef | undefined => listings.find((listing) => listing.id === id);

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
  const scored = listings // single-assignment-ignore: The fuzzy list sorts its scores once.
    .map((listing) => ({ listing, score: scoreListing(listing.name, title) }))
    .sort((left, right) => right.score - left.score);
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
  const listing = byId(listings, id);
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
