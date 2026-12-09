/** The listing choices the Etsy import makes, and the claims they make on a
 *  site listing.
 *
 *  One Etsy row links to one site listing. Two rows that claim the same
 *  listing, or a stored link and a row that disagree, are operator conflicts
 *  that the import reports instead of choosing one.
 */

import type { ListingChoice } from "#scripts/importers/etsy/match.ts";
import {
  listingClaimConflict,
  type SiteLink,
} from "#scripts/importers/etsy/site.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";

export type ImportableChoice = Exclude<
  ListingChoice,
  { kind: "ambiguous" | "broken-link" | "manual-missing" | "no-title" }
>;

type FaultChoice = Exclude<ListingChoice, ImportableChoice>;

export const isImportable = (
  choice: ListingChoice,
): choice is ImportableChoice =>
  choice.kind !== "ambiguous" &&
  choice.kind !== "broken-link" &&
  choice.kind !== "manual-missing" &&
  choice.kind !== "no-title";

/** The operator-facing reason a choice cannot be imported. */
export const choiceError = (choice: FaultChoice): string => {
  switch (choice.kind) {
    case "ambiguous":
      return `Several listings match this Etsy title: ${choice.candidates
        .map((listing) => listing.name)
        .join(", ")}. Use --link to choose one.`;
    case "broken-link":
      return `The Etsy link points to listing ${choice.linkId}, which is not on the site.`;
    case "manual-missing":
      return `--link names listing ${choice.listingId}, which is not on the site.`;
    case "no-title":
      return "The Etsy row has no title.";
  }
};

/** One row's choice, or the reason it has none. */
export type RowDecision = {
  readonly row: EtsySnapshotRow;
  readonly choice: ImportableChoice | string;
};

/** The listing conflicts that the stored links and this run's choices name. */
export const claimErrors = (
  decisions: readonly RowDecision[],
  links: ReadonlyMap<string, SiteLink>,
): ReadonlyMap<number, string> => {
  const stored = [...links].flatMap(([etsyId, link]) =>
    link.linkType === "listing" ? [{ etsyId, listingId: link.linkId }] : [],
  );
  const planned = decisions.flatMap(({ row, choice }) =>
    typeof choice === "string" || choice.kind === "create"
      ? []
      : [{ etsyId: row.id, listingId: choice.listing.id }],
  );
  const byListing = Map.groupBy(
    [...stored, ...planned],
    (claim) => claim.listingId,
  );
  return new Map(
    [...byListing].flatMap(([listingId, claims]) => {
      const ids = [...new Set(claims.map((claim) => claim.etsyId))];
      return ids.length > 1
        ? [[listingId, listingClaimConflict(listingId, ids)] as const]
        : [];
    }),
  );
};
