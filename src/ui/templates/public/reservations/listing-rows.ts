// effects: pure
/** Row rendering for the ticket page: each listing's row, each package's
 * member row, and each package's titled section. The top-level builder lays
 * out a single-package page, a multi-package page, or standalone rows beside
 * packages. */

import type { TicketListing } from "#booking/model.ts";
import {
  type PackageBundleLimit,
  packageBundleMinimum,
} from "#booking/package-cap.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  type BookingNode,
  nodePriceFieldName,
  nodeQuantityFieldName,
  packageQuantityFieldName,
} from "#booking/tree.ts";
import type {
  AttributeWithOptions,
  ListingAttributesById,
} from "#db/attributes.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { renderListingAttributes } from "#templates/public/listing-attributes.ts";
import { renderListingImage } from "#templates/public/shared.tsx";
import type { PageListingRow } from "./availability.ts";
import { renderChildBlock } from "./child-block.ts";
import { childLimitedMax } from "./child-pricing.ts";
import { renderPayMoreInput } from "./controls.ts";
import { monthsQuantity, termNoteFor } from "./plan-term.ts";
import {
  monthLabelsForListing,
  quantityOptions,
  restoredPackageQuantity,
  restoredQuantity,
} from "./quantities.ts";
import type { BookingPrefill, ChildRenderCtx, TicketPrefill } from "./types.ts";

/** Description HTML for a listing row. */
export const renderListingDescription = (description: string): string =>
  description
    ? `<div class="description-compact">${renderMarkdown(description)}</div>`
    : "";

/** The sold-out / closed badge shown on an unavailable listing row. */
export const soldOutLabel = (text: string = t("public.sold_out")): string =>
  `<span class="sold-out-label">${text}</span>`;

/** Render each ticket entry to its HTML row and join the rows into one string. */
const joinRenderedRows = <T>(
  entries: readonly T[],
  renderRow: (entry: T) => string,
): string => entries.map(renderRow).join("");

/** Render quantity selector for an listing row.
 *
 * An optional per-listing `prefill` pre-selects the quantity (clamped to the
 * available range) — used by multi-listing scenarios such as the order cart.
 * A renewal page prices its counts by the listings' months per unit. */
const listingControls = (
  info: TicketListing,
  node: BookingNode,
  hideQuantity: boolean,
  prefill: TicketPrefill | undefined,
  childCtx: ChildRenderCtx | undefined,
  renewal?: boolean | undefined,
): {
  childBlock: string;
  priceHtml: string;
  quantityHtml: string;
  termNote: string;
} => {
  const { listing } = info;
  const maxPurchasable = childLimitedMax(info, childCtx);
  const fieldName = nodeQuantityFieldName(node)!;
  const priceFieldName = nodePriceFieldName(node)!;
  return {
    childBlock: childCtx ? renderChildBlock(info, childCtx) : "",
    priceHtml: listing.canPayMore
      ? renderPayMoreInput(
          listing,
          priceFieldName,
          prefill?.customPriceMinor,
          true,
          renewal,
        )
      : "",
    quantityHtml: hideQuantity
      ? `<input type="hidden" name="${fieldName}" value="1" />`
      : `<select name="${fieldName}">${quantityOptions(
          maxPurchasable,
          restoredQuantity(
            listing.id,
            prefill,
            maxPurchasable,
            listing.minQuantity,
          ),
          monthLabelsForListing(listing, renewal),
          listing.minQuantity,
        )}</select>`,
    termNote: termNoteFor(listing, hideQuantity, renewal),
  };
};

/** Renders one listing's controls: bare on a single-listing page, in its own
 *  row on multi-listing pages. */
type RenderListingControls = (
  info: TicketListing,
  node: BookingNode,
  hideQuantity: boolean,
  prefill?: TicketPrefill,
  childCtx?: ChildRenderCtx,
  attributes?: AttributeWithOptions[],
  renewal?: boolean,
) => string;
const renderListingRow: RenderListingControls = (
  info,
  node,
  hideQuantity,
  prefill,
  childCtx,
  attributes,
  renewal,
): string => {
  const { listing, isClosed } = info;
  const imageHtml = renderListingImage(listing);
  const attributesHtml = renderListingAttributes(attributes);

  if (isClosed) {
    return `
      <div class="ticket-row sold-out">
        ${imageHtml}
        <label>${escapeHtml(listing.name)}</label>
        ${attributesHtml}
        ${soldOutLabel(t("public.registration_closed"))}
      </div>
    `;
  }

  // Required children can cap the parent below its own capacity. A ceiling
  // under the minimum is as unsellable as an empty one.
  const soldOut =
    info.isSoldOut || childLimitedMax(info, childCtx) < listing.minQuantity;
  if (soldOut) {
    return `
      <div class="ticket-row sold-out">
        ${imageHtml}
        <label>${escapeHtml(listing.name)}</label>
        ${renderListingDescription(listing.description)}
        ${attributesHtml}
        ${soldOutLabel()}
      </div>
    `;
  }

  const { childBlock, priceHtml, quantityHtml, termNote } = listingControls(
    info,
    node,
    hideQuantity,
    prefill,
    childCtx,
    renewal,
  );

  return `
    <div class="ticket-row">
      ${imageHtml}
      <label>${escapeHtml(listing.name)}${quantityHtml}</label>
      ${renderListingDescription(listing.description)}
      ${attributesHtml}
      ${priceHtml}
      ${termNote}
      ${childBlock}
    </div>
  `;
};

/** A package member row: name + fixed per-package quantity, read-only — the
 *  buyer chooses the package count, not per-member quantities. A member that is
 *  itself a parent renders its child selector under the row, exactly like a
 *  standalone parent (only VISIBLE packages may contain parents, so a hidden
 *  package never reaches the child block). */
const renderPackageMemberRow = (
  info: TicketListing,
  fixedQty: number,
  childCtx: ChildRenderCtx | undefined,
  attributes?: AttributeWithOptions[],
): string => `
    <div class="ticket-row package-member">
      ${renderListingImage(info.listing)}
      <label>${escapeHtml(
        info.listing.name,
      )} <span class="package-member-qty">&times;${fixedQty}</span></label>
      ${renderListingDescription(info.listing.description)}
      ${renderListingAttributes(attributes)}
      ${childCtx ? renderChildBlock(info, childCtx) : ""}
    </div>
  `;

/** One package's booking controls: its "number of packages" selector, then each
 * member row (each showing its fixed quantity) — unless the package hides its
 * listings from buyers, in which case only the selector shows. `limit` is the
 * most bundles of this package the buyer can book; `childCtxFor` says whether
 * a member's row carries the parent's child selector (a parent shared by two
 * bundles renders it once — see {@link buildPageListingRows}). */
type PackageRenderInput = {
  pkg: PagePackage;
  members: TicketListing[];
  limit: number;
  /** The members' joint bundle floor: the least count the stored minimums
   *  accept, and the unavailable mark when it passes the limit. */
  bundleMinimum: number;
  childCtxFor: (memberListingId: number) => ChildRenderCtx | undefined;
  attributesByListing: ListingAttributesById;
};

const renderPackageControls = ({
  attributesByListing,
  bundleMinimum,
  childCtxFor,
  limit,
  members,
  pkg,
}: PackageRenderInput): string => {
  // Every member as `id:fixedQty`, so the client knows which listing-scoped
  // questions to show/require once this package is selected — even when
  // members are hidden and render no rows of their own — and how many units
  // each chosen bundle books of a member (the child scripts total a parent's
  // units across every path that books it).
  const memberIds = members
    .map((e) => `${e.listing.id}:${pkg.quantities.get(e.listing.id) ?? 1}`)
    .join(" ");
  // An owner can raise a member's minimum after the package was saved, so
  // the select offers none or the members' joint minimum upward, and a
  // fresh page opens with that floor selected.
  const selector = `<label>${t(
    "public.package.quantity",
  )}<select name="${packageQuantityFieldName(
    pkg.groupId,
  )}" data-package-members="${memberIds}">${quantityOptions(
    limit,
    restoredPackageQuantity(pkg.groupId, limit, bundleMinimum),
    undefined,
    bundleMinimum,
  )}</select></label>`;
  const memberRows = pkg.hideListings
    ? ""
    : joinRenderedRows(members, (e) =>
        renderPackageMemberRow(
          e,
          pkg.quantities.get(e.listing.id) ?? 1,
          childCtxFor(e.listing.id),
          attributesByListing.get(e.listing.id),
        ),
      );
  return selector + memberRows;
};

/** One package as a titled section of a page selling several things: the
 * package's name (and description) above its controls, or a dimmed sold-out
 * card when no whole bundle fits any more — a raised member minimum can lift
 * the floor past a still-positive cap, and the same card covers both. The
 * page stays usable for the other items, matching the order gallery's
 * sold-out cards. */
const renderPackageSection = (input: PackageRenderInput): string => {
  const { bundleMinimum, limit, pkg } = input;
  const unavailable = limit < bundleMinimum;
  const heading = `<legend>${escapeHtml(pkg.name)}</legend>`;
  const body = unavailable
    ? soldOutLabel()
    : renderListingDescription(pkg.description) + renderPackageControls(input);
  return `<fieldset class="ticket-package${
    unavailable ? " sold-out" : ""
  }" data-package-section="${pkg.groupId}">${heading}${body}</fieldset>`;
};

const renderSingleListingControls: RenderListingControls = (
  info,
  node,
  hideQuantity,
  prefill,
  childCtx,
  _attributes,
  renewal,
): string => {
  const controls = listingControls(
    info,
    node,
    hideQuantity,
    prefill,
    childCtx,
    renewal,
  );
  const labelledQuantity = hideQuantity
    ? controls.quantityHtml
    : `<label>${monthsQuantity(info.listing, renewal)}${controls.quantityHtml}</label>`;
  return `${labelledQuantity}${controls.priceHtml}${controls.termNote}${controls.childBlock}`;
};

/** Render the per-listing rows (with their child blocks). A single-listing page
 * shows just the controls (details live in the header); multi-listing pages
 * show a compact row each. Both honour per-listing quantity pre-fills.
 * `childCtxFor` suppresses the child block on a row whose listing also has a
 * package member row on the page (that row carries the one child selector). */
const buildListingRows = (
  rows: readonly PageListingRow[],
  isSingleListing: boolean,
  hideQuantity: boolean,
  prefill: BookingPrefill | undefined,
  childCtxFor: (info: TicketListing) => ChildRenderCtx | undefined,
  attributesByListing: ListingAttributesById = new Map(),
  renewal?: boolean,
): string =>
  isSingleListing
    ? renderSingleListingControls(
        rows[0]!.info,
        rows[0]!.node,
        hideQuantity,
        prefill?.listings.get(rows[0]!.info.listing.id),
        childCtxFor(rows[0]!.info),
        undefined,
        renewal,
      )
    : joinRenderedRows(rows, ({ info, node }) =>
        renderListingRow(
          info,
          node,
          hideQuantity,
          prefill?.listings.get(info.listing.id),
          childCtxFor(info),
          attributesByListing.get(info.listing.id),
          renewal,
        ),
      );

/** The page's listing area, and the most tickets that the quantity control
 * of a listing's own row offers. */
type ListingArea = {
  html: string;
  quantityMaxFor: (info: TicketListing) => number;
};

/** Build the page's listing area. A page that IS one package (every listing a
 * member, nothing sold beside it) shows that package's count selector plus
 * read-only member rows, as before. A page selling several things shows each
 * package as a titled section, then the per-listing controls for every
 * standalone row — including a member the cart ALSO added on its own, whose
 * child selector stays on its member row so it renders exactly once. */
export const buildPageListingRows = (opts: {
  attributesByListing: ListingAttributesById;
  childCtx?: ChildRenderCtx | undefined;
  hideQuantity: boolean;
  isSingleListing: boolean;
  /** Every page package with its bundle limit, in page order. */
  packageLimits: readonly PackageBundleLimit<PagePackage>[];
  prefill?: BookingPrefill | undefined;
  renewal?: boolean | undefined;
  /** Every page listing with its booking node, in page order. */
  rows: readonly PageListingRow[];
  singlePackagePage: boolean;
  standaloneRowIds: ReadonlySet<number>;
}): ListingArea => {
  const { attributesByListing } = opts;
  const membersOf = (pkg: PagePackage): TicketListing[] => {
    const memberIds = new Set(pkg.memberListingIds);
    return opts.rows
      .map(({ info }) => info)
      .filter((info) => memberIds.has(info.listing.id));
  };
  // One child selector per parent across ALL package sections: the first
  // section selling a parent claims its child block, and an overlapping
  // bundle's later row suppresses it — duplicate same-named child fields
  // would silently drop the buyer's chosen mix.
  const claimedChildParents = new Set<number>();
  const claimChildCtx = (
    memberListingId: number,
  ): ChildRenderCtx | undefined => {
    if (claimedChildParents.has(memberListingId)) return;
    claimedChildParents.add(memberListingId);
    return opts.childCtx;
  };
  // Bundle one package's render inputs in one place so the single-package and
  // multi-package layouts share the same assembly (a duplicate would silently
  // drift one path's limit or child-ctx wiring from the other's).
  const packageInput = ({
    limit,
    pkg,
  }: PackageBundleLimit<PagePackage>): PackageRenderInput => {
    const members = membersOf(pkg);
    return {
      attributesByListing,
      bundleMinimum: packageBundleMinimum(
        pkg.quantities,
        new Map(members.map((e) => [e.listing.id, e.listing.minQuantity])),
      ),
      childCtxFor: claimChildCtx,
      limit,
      members,
      pkg,
    };
  };
  // Suppress the child block only on rows whose child selector a package
  // section ACTUALLY rendered (claimed). A sold-out or hidden package never
  // calls claimChildCtx, so a standalone parent that is also its member must
  // keep its own child selector — otherwise the buyer sees no child choice
  // at all for a still-bookable standalone path.
  const standaloneChildCtx = (
    info: TicketListing,
  ): ChildRenderCtx | undefined =>
    claimedChildParents.has(info.listing.id) ? undefined : opts.childCtx;
  const sectionsAndRows = (): string => {
    const packageSections = opts.packageLimits
      .map((entry) => renderPackageSection(packageInput(entry)))
      .join("");
    const standalone = opts.rows.filter(({ info }) =>
      opts.standaloneRowIds.has(info.listing.id),
    );
    // A cart of overlapping bundles may have NO standalone rows at all (every
    // listing books through a package) — the sections are the whole page then.
    if (standalone.length === 0) return packageSections;
    return packageSections + standaloneRows(standalone);
  };
  const standaloneRows = (standalone: readonly PageListingRow[]): string =>
    buildListingRows(
      standalone,
      // The bare single-listing controls (no name row — details live in the
      // header) only fit a page with nothing else on it. Beside a package
      // section, even a lone standalone row needs its named row, or the buyer
      // sees an unlabelled quantity selector under the bundle.
      opts.isSingleListing && opts.packageLimits.length === 0,
      opts.hideQuantity,
      opts.prefill,
      standaloneChildCtx,
      attributesByListing,
      opts.renewal,
    );
  // The render claims each child selector first, so the claims are complete
  // before a caller asks for a row's most tickets.
  const html = opts.singlePackagePage
    ? renderPackageControls(packageInput(opts.packageLimits[0]!))
    : sectionsAndRows();
  return {
    html,
    quantityMaxFor: (info) => childLimitedMax(info, standaloneChildCtx(info)),
  };
};
