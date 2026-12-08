// effects: pure
import type { PackagePrices } from "#db/groups/statements.ts";
import type { Group } from "#types";

/**
 * The **page package** is one package bundle offered on a booking page. A page
 * can sell any number of bundles alongside ordinary listings. Each bundle
 * carries its own group id, quantity map, and hide flag instead of using
 * page-wide fields. A single-package page is a page whose `packages` array has
 * one entry ("a single item is an array of one").
 *
 * `TreePackage` is the structural core the pure tree builder needs. It can be
 * rebuilt from stored data with no group row in hand (the payment webhook does
 * this). `PagePackage` adds the display fields a rendered page needs.
 */

/** The structural facts of one package bundle: which listings it books, how
 * many of each per package, and its price overrides. */
export type TreePackage = {
  readonly groupId: number;
  /** Member listing ids, in display order. */
  readonly memberListingIds: readonly number[];
  /** How many of each member one package includes (every member, default 1). */
  readonly quantities: ReadonlyMap<number, number>;
  /** Flat per-member price overrides in minor units (only members that have
   * one — a positive price or an explicit free 0). */
  readonly prices: ReadonlyMap<number, number>;
  /** Each customisable member's per-day overrides (day count → minor units). */
  readonly dayPrices: ReadonlyMap<number, ReadonlyMap<number, number>>;
  /** Whether buyers see the member listings, or only the package name. */
  readonly hideListings: boolean;
};

/** One package bundle as a booking page carries it: the structural facts plus
 * the group's display fields. */
export type PagePackage = TreePackage & {
  readonly name: string;
  readonly description: string;
  readonly terms: string;
};

/** Build one {@link PagePackage} from its group row, its page members (in
 * display order), and its loaded member pricing. */
export const buildPagePackage = (
  group: Group,
  memberListingIds: readonly number[],
  pricing: PackagePrices,
): PagePackage => ({
  dayPrices: pricing.dayPrices,
  description: group.description,
  groupId: group.id,
  hideListings: group.hidePackageListings,
  memberListingIds,
  name: group.name,
  prices: pricing.prices,
  quantities: pricing.quantities,
  terms: group.termsAndConditions,
});

/** The listing ids booked by any of the given packages. */
export const packageMemberIds = (
  packages: readonly TreePackage[],
): Set<number> => new Set(packages.flatMap((pkg) => [...pkg.memberListingIds]));

/** The member listings a page ALSO sells standalone: those the visitor added
 * by the listing's own slug (beside its package). Non-members always sell
 * standalone, so they are not listed here. On a package-less page the set is
 * empty and unused. */
export const explicitStandaloneIds = (
  listings: readonly { id: number; slug: string }[],
  packages: readonly TreePackage[],
  slugs: readonly string[],
): Set<number> => {
  const memberIds = packageMemberIds(packages);
  const slugSet = new Set(slugs);
  return new Set(
    listings
      .filter(
        (listing) => memberIds.has(listing.id) && slugSet.has(listing.slug),
      )
      .map((listing) => listing.id),
  );
};

/** The terms a page with packages must show: each package's own terms (in page
 * order, without repeats), or the fallback when no package carries any. */
export const combinedPackageTerms = (
  packages: readonly PagePackage[],
  fallback: string,
): string => {
  const terms = [...new Set(packages.map((pkg) => pkg.terms))].filter(
    (text) => text.length > 0,
  );
  return terms.length > 0 ? terms.join("\n\n") : fallback;
};

/** Map each parent listing id to its single package path from top-level lines.
 * Set only when every line of that listing books through the same package. A
 * parent also sold standalone or through two packages has no single path. Its
 * folded child rows stay unstamped because they belong to the order, not one
 * bundle. */
export const soleParentPackageIds = (
  lines: readonly { listingId: number; packageGroupId?: number | undefined }[],
): Map<number, number> => {
  const byParent = new Map<number, number>();
  const mixed = new Set<number>();
  for (const line of lines) {
    if (mixed.has(line.listingId)) continue;
    const groupId = line.packageGroupId ?? 0;
    const seen = byParent.get(line.listingId);
    if (seen === undefined) {
      byParent.set(line.listingId, groupId);
    } else if (seen !== groupId) {
      byParent.delete(line.listingId);
      mixed.add(line.listingId);
    }
  }
  for (const [listingId, groupId] of byParent) {
    if (groupId === 0) byParent.delete(listingId);
  }
  return byParent;
};

/** Stamp each folded child row with its parent's package when the parent books
 * through only one path (see {@link soleParentPackageIds}). Bundle add-ons then
 * group under it on tickets and emails. Top-level rows keep the package their
 * own line carries. */
export const stampChildRowPackages = <
  T extends {
    parentListingId?: number | undefined;
    packageGroupId?: number | undefined;
  },
>(
  rows: readonly T[],
  soleParentPackage: ReadonlyMap<number, number>,
): T[] =>
  rows.map((row) => {
    if ((row.packageGroupId ?? 0) !== 0) return row;
    const parentId = row.parentListingId ?? 0;
    const groupId =
      parentId === 0 ? undefined : soleParentPackage.get(parentId);
    return groupId === undefined ? row : { ...row, packageGroupId: groupId };
  });
