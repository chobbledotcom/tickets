// effects: pure
import type { TicketListing } from "#booking/model.ts";
import type { TreePackage } from "#booking/page-packages.ts";
import { selectPriceRule } from "#booking/price-tree.ts";
import {
  type BookingNode,
  type BookingTree,
  childNodeKey,
  groupMemberNodeKey,
  listingNodeKey,
  type PriceRule,
  packageMemberNodeKey,
  type QuantityRule,
  type Visibility,
} from "#booking/tree.ts";
import { map } from "#fp";
import type { ListingWithCount } from "#types";

/**
 * Pure, DB-free builder that turns resolved page data (listings, package
 * bundles, and per-parent children) into the canonical {@link BookingTree}. It
 * decides each node's identity and facets in one place. Render and the fold,
 * price, and capacity walks all share this tree instead of re-deriving
 * membership. No I/O: the caller loads the tables and passes resolved shapes.
 */

/** Resolved inputs computed before render, mirroring `ticketPage` and
 * `getTicketContext` with no extra queries. `packages` carries each package
 * bundle on the page (empty for a plain listing page). A listing builds one
 * node per bookable path: one member node per package, plus a standalone node
 * when sold on its own. An order can book a listing through overlapping
 * packages and standalone, with separate price, quantity, and row per path.
 * `standaloneListingIds` names package members also sold standalone.
 * Non-members always sell standalone. `root` names a regular group page's
 * identity. A package page needs no root because `packages` supplies it. */
export type BuildTreeInput = {
  readonly listings: readonly TicketListing[];
  readonly rootGroupId?: number | undefined;
  /** The package bundles sold on this page, in page order. */
  readonly packages?: readonly TreePackage[] | null | undefined;
  /** Member listings that ALSO sell standalone on this page. */
  readonly standaloneListingIds?: ReadonlySet<number> | undefined;
  /** Required children per parent listing id (already hydrated + availability). */
  readonly childrenByParentId?:
    | ReadonlyMap<number, readonly TicketListing[]>
    | undefined;
};

/** Which price a listing charges, in precedence order: a package `OVERRIDE`
 * wins, then pay-what-you-want (`PAY_MORE`), then a customisable listing's
 * `DAY_PRICE`, then `BASE`. A fixed daily listing (`customisable_days` false)
 * is not day-priced. It charges `unit_price` and uses the date only for
 * availability, so it stays `BASE` or `PAY_MORE`. Its date and duration live in
 * `dateSpan`, not its price rule. A customisable package member's `dayOverrides`
 * ride the `DAY_PRICE` rule. `effectivePrice` checks them before the listing's
 * day price, while a flat `OVERRIDE` still wins outright. */
const derivePriceRule = (
  listing: ListingWithCount,
  overrideMinor: number | undefined,
  dayOverrides?: ReadonlyMap<number, number> | undefined,
): PriceRule =>
  // Map the listing onto the shared precedence inputs and let
  // {@link selectPriceRule} pick the winning tier. A flat override outranks
  // pay-more, but the two never coexist: packages cannot contain
  // pay-what-you-want listings, so an overridden line is never PAY_MORE.
  selectPriceRule({
    customisableDays: listing.customisableDays,
    dayOverrides,
    overrideMinor,
    payMore: listing.canPayMore,
  });

/** Build a required-child node under `parent` (`edgeRef: parent_child`). Its
 * `nodeKey` embeds `parentNodeKey` so the same child under a standalone,
 * package, or group parent stays distinct. Visibility is inherited: a child of
 * a `HIDDEN` node (such as a hidden package member) is `HIDDEN` regardless of
 * its own flag. A `HIDDEN`-dropping projection can never name a descendant of a
 * hidden package member. A `HIDDEN` child is still a node, so fold and compat
 * scripts keep using it. */
const buildChildNode =
  (parentNodeKey: string, parentId: number, parentHidden: boolean) =>
  (child: TicketListing): BookingNode => ({
    children: [],
    edgeRef: { kind: "parent_child", parentId },
    listing: child.listing,
    listingId: child.listing.id,
    nodeKey: childNodeKey(parentNodeKey, child.listing.id),
    priceRule: derivePriceRule(child.listing, undefined),
    quantityRule: { kind: "BUYER_CHOICE" },
    visibility: parentHidden || child.listing.hidden ? "HIDDEN" : "SHOWN",
  });

/** Required-child nodes of the parent addressed by `parentNodeKey`, or none
 * when it has no children. Every node kind shares this, including a package
 * member that is itself a parent. `parentHidden` carries the parent node's
 * visibility down so every descendant of a hidden package member is hidden
 * too. */
const buildChildren = (
  input: BuildTreeInput,
  parentNodeKey: string,
  parentId: number,
  parentHidden: boolean,
): BookingNode[] =>
  map(buildChildNode(parentNodeKey, parentId, parentHidden))([
    ...(input.childrenByParentId?.get(parentId) ?? []),
  ]);

/** The facets that differ between the two top-level node kinds (a standalone
 * listing and a package member). Everything else about the node is shared. */
type TopLevelNodeFacets = {
  readonly nodeKey: string;
  readonly edgeRef: BookingNode["edgeRef"];
  readonly priceRule: PriceRule;
  readonly quantityRule: QuantityRule;
  readonly visibility: Visibility;
};

/** Assemble a top-level (date-less) booking node from its listing and varying
 * facets. Standalone listings and package members build the same node shape
 * here. Required children are built here and inherit the node's visibility. A
 * hidden package member hides its whole subtree, while a shown node lets
 * children hide only themselves. */
const buildTopLevelNode = (
  input: BuildTreeInput,
  listing: ListingWithCount,
  facets: TopLevelNodeFacets,
): BookingNode => ({
  children: buildChildren(
    input,
    facets.nodeKey,
    listing.id,
    facets.visibility === "HIDDEN",
  ),
  edgeRef: facets.edgeRef,
  listing,
  listingId: listing.id,
  nodeKey: facets.nodeKey,
  priceRule: facets.priceRule,
  quantityRule: facets.quantityRule,
  visibility: facets.visibility,
});

/** Build one top-level node for a standalone/cart/regular-group member, wiring in
 * any required children so a parent is just a node with `children`. */
const buildListingNode = (
  input: BuildTreeInput,
  info: TicketListing,
): BookingNode => {
  const { listing } = info;
  const edgeRef =
    input.rootGroupId === undefined
      ? ({ kind: "none" } as const)
      : ({ groupId: input.rootGroupId, kind: "group_member" } as const);
  const nodeKey =
    input.rootGroupId === undefined
      ? listingNodeKey(listing.id)
      : groupMemberNodeKey(input.rootGroupId, listing.id);
  return buildTopLevelNode(input, listing, {
    edgeRef,
    nodeKey,
    priceRule: derivePriceRule(listing, undefined),
    quantityRule: { kind: "BUYER_CHOICE" },
    visibility: "SHOWN",
  });
};

/** Build one package member node: a `FIXED(memberQty)` node priced by any
 * per-member override, `HIDDEN` when its package hides its listings. The
 * `× packageQty` multiply happens at fold time, so the render-time quantity is
 * the per-package fixed count. */
const buildPackageMemberNode =
  (input: BuildTreeInput, pkg: TreePackage) =>
  (info: TicketListing): BookingNode => {
    const { listing } = info;
    const fixedQty = pkg.quantities.get(listing.id) ?? 1;
    const overrideMinor = pkg.prices.get(listing.id);
    const visibility: Visibility = pkg.hideListings ? "HIDDEN" : "SHOWN";
    const quantityRule: QuantityRule = { kind: "FIXED", qty: fixedQty };
    const nodeKey = packageMemberNodeKey(pkg.groupId, listing.id);
    return buildTopLevelNode(input, listing, {
      edgeRef: { groupId: pkg.groupId, kind: "group_member" },
      nodeKey,
      priceRule: derivePriceRule(
        listing,
        overrideMinor,
        pkg.dayPrices.get(listing.id),
      ),
      quantityRule,
      visibility,
    });
  };

/** Construct the canonical {@link BookingTree} for a booking page with one node
 * per bookable path. Build a member node for each package that includes a
 * listing, plus a standalone node for non-members or standalone members. */
export const buildBookingTree = (input: BuildTreeInput): BookingTree => {
  const packages = input.packages ?? [];
  const nodes = [...input.listings].flatMap((info) => {
    const memberOf = packages.filter((pkg) =>
      pkg.memberListingIds.includes(info.listing.id),
    );
    const standalone =
      memberOf.length === 0 ||
      (input.standaloneListingIds?.has(info.listing.id) ?? false);
    return [
      ...map((pkg: TreePackage) => buildPackageMemberNode(input, pkg)(info))(
        memberOf,
      ),
      ...(standalone ? [buildListingNode(input, info)] : []),
    ];
  });
  return { nodes };
};
