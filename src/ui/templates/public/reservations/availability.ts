// effects: pure
/** Page-level availability and tree-shaping helpers. Computes the
 * unavailability message, booking tree, standalone rows, sold-out state, and
 * lone header listing. */

import { type BuildTreeInput, buildBookingTree } from "#booking/build-tree.ts";
import type { TicketListing } from "#booking/model.ts";
import {
  type PackageBundleLimit,
  type PackageLimitInfo,
  pageBundleLimits,
  rowTicketLimit,
} from "#booking/package-cap.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  type BookingNode,
  type BookingTree,
  standaloneListingIds,
} from "#booking/tree.ts";
import { reduce, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { ListingWithCount } from "#types";

/** Unavailability message shown when all listings are sold out or closed */
export const unavailableMessage = (
  allClosed: boolean,
  isSingleListing: boolean,
): string => {
  if (isReadOnly() || allClosed) return t("public.ticket.registration_closed");
  return isSingleListing
    ? t("public.ticket.listing_full")
    : t("public.multi.all_sold_out");
};

/** Whether one standalone row sells nothing: sold out, closed, held below its
 *  minimum by its bookable children, or short on its own remaining. A parent
 *  whose bookable children serve fewer parent tickets than its minimum sells
 *  nothing, so the whole page reads sold out. */
const standaloneRowUnavailable = (
  info: TicketListing,
  page: PackageLimitInfo,
): boolean => {
  if (info.isSoldOut || info.isClosed) return true;
  return (
    rowTicketLimit(
      info,
      page.childrenByParentId?.get(info.listing.id) ?? [],
      page,
    ) < info.listing.minQuantity
  );
};

/** Each page package's bundle limit, plus whether the whole page must show as
 * sold out (nothing standalone left AND no package bookable). */
export const packagePageAvailability = <P extends PagePackage>(
  packages: P[],
  tree: BookingTree,
  listings: TicketListing[],
  standaloneRowIds: ReadonlySet<number>,
  page: PackageLimitInfo,
): { packageLimits: PackageBundleLimit<P>[]; soldOut: boolean } => {
  const packageLimits = pageBundleLimits(tree, packages, page);
  const standaloneUnavailable = listings
    .filter((info) => standaloneRowIds.has(info.listing.id))
    .every((e) => standaloneRowUnavailable(e, page));
  const packagesUnavailable = packageLimits.every(({ limit }) => limit === 0);
  return {
    packageLimits,
    // Sold out only when every standalone row AND every bundle is dead. A
    // bundle with an unavailable member already reads limit 0. A package-less
    // page has no bundles, so only its listings decide availability.
    soldOut: standaloneUnavailable && packagesUnavailable,
  };
};

/** The lone listing whose rich details (image, date, location) head the page
 * and feed OpenGraph tags. Returns null for a multi-listing page or hidden
 * package, so a single-member hidden package never exposes its member here. */
export const headerListing = (
  listings: TicketListing[],
  packages: PagePackage[],
): ListingWithCount | null =>
  listings.length === 1 && !packages.some((pkg) => pkg.hideListings)
    ? listings[0]!.listing
    : null;

/** One page listing with the booking node its row reads. */
export type PageListingRow = { info: TicketListing; node: BookingNode };

/** Build the page's booking tree and row-shaping facts. Returns each listing
 * paired with its node and the standalone quantity rows (`BUYER_CHOICE`
 * nodes). Also reports whether the page is a single package with no
 * standalone listings. */
export const buildPageTree = (
  input: BuildTreeInput,
  packageCount: number,
): {
  rows: PageListingRow[];
  standaloneRowIds: Set<number>;
  singlePackagePage: boolean;
  tree: BookingTree;
} => {
  const tree = buildBookingTree(input);
  const standaloneRowIds = standaloneListingIds(tree);
  // A BUYER_CHOICE node wins over any earlier node for the same listing id. A
  // dual-path listing resolves to its standalone node, not its member node.
  // Every other kind keeps the first node seen.
  const nodeByListingId = reduce((acc, node: BookingNode) => {
    if (!acc.has(node.listingId) || node.quantityRule.kind === "BUYER_CHOICE") {
      acc.set(node.listingId, node);
    }
    return acc;
  }, new Map<number, BookingNode>())([...tree.nodes]);
  // The tree is built from this page's listings, so every listing has a node.
  // Pair them here, once, so no renderer carries a lookup or a message.
  const rows = input.listings.map((info) => ({
    info,
    node: requiredMapValue(nodeByListingId, info.listing.id),
  }));
  return {
    rows,
    singlePackagePage: packageCount === 1 && standaloneRowIds.size === 0,
    standaloneRowIds,
    tree,
  };
};
