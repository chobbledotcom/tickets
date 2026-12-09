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
import { firstOf, requireValue } from "#shared/required-value.ts";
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

type RenderedPart = { html: string; rendered: Set<number> };

/** Render each ticket entry to its HTML row while threading rendered question ids. */
const joinRenderedParts = <T>(
  entries: readonly T[],
  rendered: Set<number>,
  renderEntry: (entry: T, rendered: Set<number>) => RenderedPart,
): RenderedPart =>
  entries.reduce<RenderedPart>(
    (acc, entry) => {
      const part = renderEntry(entry, acc.rendered);
      return { html: acc.html + part.html, rendered: part.rendered };
    },
    { html: "", rendered },
  );

const childBlockPart = (
  info: TicketListing,
  childCtx: ChildRenderCtx | undefined,
  rendered: Set<number>,
): RenderedPart =>
  childCtx
    ? renderChildBlock(info, { ...childCtx, rendered })
    : { html: "", rendered };

type ListingRowInput = {
  attributes?: AttributeWithOptions[] | undefined;
  childCtx: ChildRenderCtx | undefined;
  hideQuantity: boolean;
  info: TicketListing;
  node: BookingNode;
  prefill: TicketPrefill | undefined;
  renewal?: boolean | undefined;
};

/** Render quantity selector for an listing row.
 *
 * An optional per-listing `prefill` pre-selects the quantity (clamped to the
 * available range) — used by multi-listing scenarios such as the order cart.
 * A renewal page prices its counts by the listings' months per unit. */
const listingControls = (
  { childCtx, hideQuantity, info, node, prefill, renewal }: ListingRowInput,
  rendered: Set<number>,
): {
  childBlock: string;
  priceHtml: string;
  quantityHtml: string;
  rendered: Set<number>;
  termNote: string;
} => {
  const { listing } = info;
  const maxPurchasable = childLimitedMax(info, childCtx);
  const fieldName = requireValue(
    nodeQuantityFieldName(node),
    "Listing node has no quantity field",
  );
  const childPart = childBlockPart(info, childCtx, rendered);
  return {
    childBlock: childPart.html,
    priceHtml: listing.canPayMore
      ? renderPayMoreInput(
          listing,
          requireValue(
            nodePriceFieldName(node),
            "Pay-more listing node has no price field",
          ),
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
    rendered: childPart.rendered,
    termNote: termNoteFor(listing, hideQuantity, renewal),
  };
};

/** Renders one listing's controls: bare on a single-listing page, in its own
 *  row on multi-listing pages. */
const renderListingRow = (
  input: ListingRowInput,
  rendered: Set<number>,
): RenderedPart => {
  const { attributes, childCtx, info } = input;
  const { listing, isClosed } = info;
  const imageHtml = renderListingImage(listing);
  const attributesHtml = renderListingAttributes(attributes);

  if (isClosed) {
    return {
      html: `
      <div class="ticket-row sold-out">
        ${imageHtml}
        <label>${escapeHtml(listing.name)}</label>
        ${attributesHtml}
        ${soldOutLabel(t("public.registration_closed"))}
      </div>
    `,
      rendered,
    };
  }

  // Required children can cap the parent below its own capacity. A ceiling
  // under the minimum is as unsellable as an empty one.
  const soldOut =
    info.isSoldOut || childLimitedMax(info, childCtx) < listing.minQuantity;
  if (soldOut) {
    return {
      html: `
      <div class="ticket-row sold-out">
        ${imageHtml}
        <label>${escapeHtml(listing.name)}</label>
        ${renderListingDescription(listing.description)}
        ${attributesHtml}
        ${soldOutLabel()}
      </div>
    `,
      rendered,
    };
  }

  const controls = listingControls(input, rendered);
  return {
    html: `
    <div class="ticket-row">
      ${imageHtml}
      <label>${escapeHtml(listing.name)}${controls.quantityHtml}</label>
      ${renderListingDescription(listing.description)}
      ${attributesHtml}
      ${controls.priceHtml}
      ${controls.termNote}
      ${controls.childBlock}
    </div>
  `,
    rendered: controls.rendered,
  };
};

/** Package member row showing name and read-only per-package quantity. The
 *  buyer chooses the package count, not per-member quantities. A member that is
 *  a parent renders its child selector under the row like a standalone parent.
 *  Only visible packages can contain parents, so hidden packages skip this. */
const renderPackageMemberRow = (
  info: TicketListing,
  fixedQty: number,
  childCtx: ChildRenderCtx | undefined,
  rendered: Set<number>,
  attributes?: AttributeWithOptions[],
): RenderedPart => {
  const childPart = childBlockPart(info, childCtx, rendered);
  return {
    html: `
    <div class="ticket-row package-member">
      ${renderListingImage(info.listing)}
      <label>${escapeHtml(
        info.listing.name,
      )} <span class="package-member-qty">&times;${fixedQty}</span></label>
      ${renderListingDescription(info.listing.description)}
      ${renderListingAttributes(attributes)}
      ${childPart.html}
    </div>
  `,
    rendered: childPart.rendered,
  };
};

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

/** One package's booking controls: package count selector and member rows with
 * fixed quantities. Hidden-listing packages show only the selector. `limit` is
 * the max bundles bookable. `childCtxFor` decides whether a member row renders
 * the child selector (shared parents render once, see
 * {@link buildPageListingRows}). */
const renderPackageControls = (
  {
    attributesByListing,
    bundleMinimum,
    childCtxFor,
    limit,
    members,
    pkg,
  }: PackageRenderInput,
  rendered: Set<number>,
): RenderedPart => {
  // Encode every member as `id:fixedQty`. The client uses this to show and
  // require listing-scoped questions once selected, even when members are
  // hidden. It also tells child scripts how many units each bundle books of a
  // parent across all paths.
  const memberIds = members
    .map((e) => `${e.listing.id}:${pkg.quantities.get(e.listing.id) ?? 1}`)
    .join(" ");
  // An owner can raise a member's minimum after saving the package. The select
  // therefore offers none or the joint minimum upward, and opens at that floor.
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
  const memberPart = pkg.hideListings
    ? { html: "", rendered }
    : joinRenderedParts(members, rendered, (e, currentRendered) =>
        renderPackageMemberRow(
          e,
          pkg.quantities.get(e.listing.id) ?? 1,
          childCtxFor(e.listing.id),
          currentRendered,
          attributesByListing.get(e.listing.id),
        ),
      );
  return { html: selector + memberPart.html, rendered: memberPart.rendered };
};

/** Render one package as a titled section on a multi-item page. Shows name,
 * description, and controls, or a dimmed sold-out card when no bundle fits (or
 * a raised minimum exceeds the cap). Other items stay usable, matching the
 * order gallery's sold-out cards. */
const renderPackageSection = (
  input: PackageRenderInput,
  rendered: Set<number>,
): RenderedPart => {
  const { bundleMinimum, limit, pkg } = input;
  const heading = `<legend>${escapeHtml(pkg.name)}</legend>`;
  if (limit < bundleMinimum) {
    return {
      html: `<fieldset class="ticket-package sold-out" data-package-section="${pkg.groupId}">${heading}${soldOutLabel()}</fieldset>`,
      rendered,
    };
  }
  const controls = renderPackageControls(input, rendered);
  return {
    html: `<fieldset class="ticket-package" data-package-section="${pkg.groupId}">${heading}${renderListingDescription(pkg.description)}${controls.html}</fieldset>`,
    rendered: controls.rendered,
  };
};

const renderSingleListingControls = (
  input: ListingRowInput,
  rendered: Set<number>,
): RenderedPart => {
  const controls = listingControls(input, rendered);
  const labelledQuantity = input.hideQuantity
    ? controls.quantityHtml
    : `<label>${monthsQuantity(input.info.listing, input.renewal)}${controls.quantityHtml}</label>`;
  return {
    html: `${labelledQuantity}${controls.priceHtml}${controls.termNote}${controls.childBlock}`,
    rendered: controls.rendered,
  };
};

const buildListingRows = (
  rows: readonly PageListingRow[],
  isSingleListing: boolean,
  hideQuantity: boolean,
  rendered: Set<number>,
  prefill: BookingPrefill | undefined,
  childCtxFor: (info: TicketListing) => ChildRenderCtx | undefined,
  attributesByListing: ListingAttributesById,
  renewal?: boolean,
): RenderedPart => {
  const rowInput = (
    { info, node }: PageListingRow,
    attributes?: AttributeWithOptions[],
  ): ListingRowInput => ({
    attributes,
    childCtx: childCtxFor(info),
    hideQuantity,
    info,
    node,
    prefill: prefill?.listings.get(info.listing.id),
    renewal,
  });
  return isSingleListing
    ? renderSingleListingControls(
        rowInput(firstOf(rows, "Single-listing page has no rows")[0]),
        rendered,
      )
    : joinRenderedParts(rows, rendered, (row, currentRendered) =>
        renderListingRow(
          rowInput(row, attributesByListing.get(row.info.listing.id)),
          currentRendered,
        ),
      );
};

/** The page's listing area, and the most tickets that the quantity control
 * of a listing's own row offers. */
type ListingArea = {
  html: string;
  quantityMaxFor: (info: TicketListing) => number;
};

/** Build the page's listing area. A single-package page shows that package's
 * count selector plus read-only member rows. A multi-item page shows each
 * package as a titled section, then per-listing controls for standalone rows.
 * A member also added standalone keeps its child selector on its member row so
 * it renders once. */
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
  const preparedPackages = opts.packageLimits.map(({ limit, pkg }) => {
    const members = membersOf(pkg);
    const bundleMinimum = packageBundleMinimum(
      pkg.quantities,
      new Map(members.map((e) => [e.listing.id, e.listing.minQuantity])),
    );
    return {
      bundleMinimum,
      // A sold-out or hidden package renders no member rows, so it never claims
      // a child selector from a later package or a standalone row.
      claimsMembers:
        !pkg.hideListings && (opts.singlePackagePage || limit >= bundleMinimum),
      limit,
      members,
      pkg,
    };
  });
  // Render one child selector per parent across all package sections. The first
  // section selling a parent claims its child block, and later overlapping
  // bundles suppress it. Otherwise, duplicate same-named child fields silently
  // drop the buyer's chosen mix.
  const claimingPackageByListingId = new Map(
    preparedPackages
      .flatMap((entry, index) =>
        entry.claimsMembers
          ? entry.members.map((member) => [member.listing.id, index] as const)
          : [],
      )
      .toReversed(),
  );
  const packageInput = (
    entry: (typeof preparedPackages)[number],
    index: number,
  ): PackageRenderInput => ({
    attributesByListing,
    bundleMinimum: entry.bundleMinimum,
    childCtxFor: (memberListingId) =>
      claimingPackageByListingId.get(memberListingId) === index
        ? opts.childCtx
        : undefined,
    limit: entry.limit,
    members: entry.members,
    pkg: entry.pkg,
  });
  const standaloneChildCtx = (
    info: TicketListing,
  ): ChildRenderCtx | undefined =>
    claimingPackageByListingId.has(info.listing.id) ? undefined : opts.childCtx;
  const initialRendered = opts.childCtx?.rendered ?? new Set<number>();
  const standaloneRows = (
    standalone: readonly PageListingRow[],
    rendered: Set<number>,
  ): RenderedPart =>
    buildListingRows(
      standalone,
      // The bare single-listing controls (no name row — details live in the
      // header) only fit a page with nothing else on it. Beside a package
      // section, even a lone standalone row needs its named row, or the buyer
      // sees an unlabelled quantity selector under the bundle.
      opts.isSingleListing && opts.packageLimits.length === 0,
      opts.hideQuantity,
      rendered,
      opts.prefill,
      standaloneChildCtx,
      attributesByListing,
      opts.renewal,
    );
  const sectionsAndRows = (): string => {
    const packagesPart = joinRenderedParts(
      preparedPackages.map((entry, index) => packageInput(entry, index)),
      initialRendered,
      renderPackageSection,
    );
    const standalone = opts.rows.filter(({ info }) =>
      opts.standaloneRowIds.has(info.listing.id),
    );
    // A cart of overlapping bundles can have no standalone rows at all (every
    // listing books through a package). The sections are the whole page then.
    if (standalone.length === 0) return packagesPart.html;
    return (
      packagesPart.html + standaloneRows(standalone, packagesPart.rendered).html
    );
  };
  const html = opts.singlePackagePage
    ? renderPackageControls(
        packageInput(
          firstOf(preparedPackages, "Single-package page has no package")[0],
          0,
        ),
        initialRendered,
      ).html
    : sectionsAndRows();
  return {
    html,
    quantityMaxFor: (info) => childLimitedMax(info, standaloneChildCtx(info)),
  };
};
