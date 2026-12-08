// effects: pure
/** Per-parent child selector rendering. Emits each bookable child as a quantity
 * row, or an informational auto-select marker when there is only one. Also
 * renders total guidance, pay-more price inputs, and deduped non-required
 * questions. Requiredness and totals are enforced server-side. */

import {
  type ChildDatesByDayCount,
  childCanBeBooked,
  dayCountsChildSupports,
  encodeChildDatesByDayCount,
  type TicketListing,
} from "#booking/model.ts";
import { childTicketLimit, groupCapacityInfo } from "#booking/package-cap.ts";
import { childPriceFieldName, childQuantityFieldName } from "#booking/tree.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { pairKey } from "#shared/keys.ts";
import { renderListingAttributes } from "#templates/public/listing-attributes.ts";
import type { ListingWithCount } from "#types";
import {
  childLimitedMax,
  childPriceLabel,
  childPriceMinor,
  childQuestionsToRender,
} from "./child-pricing.ts";
import { renderPayMoreInput } from "./controls.ts";
import { quantityOptions, restoredChildQty } from "./quantities.ts";
import { renderQuestion } from "./questions.tsx";
import type { ChildRenderCtx } from "./types.ts";

/** Adds the child date data the browser uses to disable impossible choices. */
const childDateAttrs = (
  parentId: number,
  child: TicketListing,
  childDatesById: ReadonlyMap<string, ChildDatesByDayCount>,
): string => {
  const attrs: string[] = [];
  const dates = childDatesById.get(pairKey(parentId, child.listing.id));
  if (dates !== undefined) {
    attrs.push(
      ` data-child-dates="${escapeHtml(encodeChildDatesByDayCount(dates))}"`,
    );
  }
  const dayCounts = dayCountsChildSupports(child);
  if (dayCounts !== null) {
    attrs.push(` data-child-spans="${escapeHtml(dayCounts.join(","))}"`);
  }
  return attrs.join("");
};

/** The non-required pay-more price input a bookable child folds under a parent.
 * Emitted for every pay-more child (selectable or sole auto-selected) so the
 * server fold and the compat/required client scripts can read it. */
const childPriceInput = (
  parent: ListingWithCount,
  child: TicketListing,
): string =>
  child.listing.canPayMore
    ? renderPayMoreInput(
        child.listing,
        childPriceFieldName(parent.id, child.listing.id),
        undefined,
        false,
      )
    : "";

/** The `name (price)` label a visible child shows: the escaped listing name
 * followed by its {@link childPriceLabel}, trimmed. Shared by the selectable
 * option and the sole auto-select marker so the two cannot drift. */
const namedChildPriceLabel = (
  child: TicketListing,
  parent: ListingWithCount,
  showZero: boolean,
): string =>
  `${escapeHtml(child.listing.name)} ${childPriceLabel(
    child.listing,
    parent,
    showZero,
  )}`.trim();

/** Shared inputs to a child-option render: parent, child, daily-child date
 * map, whether to show £0 prices, and pre-rendered attribute HTML. Bundling
 * these once keeps the selectable and sole-auto-select renderers from
 * repeating and drifting across five parameters. */
type ChildOptionInput = {
  parent: ListingWithCount;
  child: TicketListing;
  childDatesById: ReadonlyMap<string, ChildDatesByDayCount>;
  showZero: boolean;
  attributesHtml: string;
};

/** Shared parts derived from one {@link ChildOptionInput}: bookable flag,
 * parent id, child listing, date/span attributes, and `name (price)` label.
 * Also builds the pay-more price input, or "" when unbookable. Deriving them
 * once keeps both child renderers in sync. */
const childOptionParts = ({
  child,
  childDatesById,
  parent,
  showZero,
}: ChildOptionInput): {
  bookable: boolean;
  parentId: number;
  listing: TicketListing["listing"];
  dateAttrs: string;
  namedLabel: string;
  priceHtml: string;
} => {
  const bookable = childCanBeBooked(child);
  return {
    bookable,
    dateAttrs: childDateAttrs(parent.id, child, childDatesById),
    listing: child.listing,
    namedLabel: namedChildPriceLabel(child, parent, showZero),
    parentId: parent.id,
    priceHtml: bookable ? childPriceInput(parent, child) : "",
  };
};

/** Render one child as a per-unit quantity row: a `childQty<parentId>_<childId>`
 *  select over `0..childLimit`, plus — for a bookable pay-more child — its
 *  non-required price input. A sold-out/closed/inactive child renders a disabled
 *  select fixed at 0, never selectable. The select is non-required in
 *  markup. The server fold validates the per-parent total. A bookable
 *  child also carries its date/span compatibility attributes ({@link
 *  childDateAttrs}) for the client compatibility script. */
const renderChildOption = (
  input: ChildOptionInput,
  childLimit: number,
): string => {
  const { bookable, dateAttrs, listing, namedLabel, parentId, priceHtml } =
    childOptionParts(input);
  const selectName = childQuantityFieldName(parentId, listing.id);
  const label = bookable
    ? namedLabel
    : escapeHtml(t("public.ticket.child_unavailable", { name: listing.name }));
  const select = bookable
    ? `<select name="${selectName}" data-child-qty="${listing.id}"${dateAttrs}>${quantityOptions(
        childLimit,
        restoredChildQty(parentId, listing.id, childLimit),
      )}</select>`
    : `<select name="${selectName}" disabled><option value="0" selected>0</option></select>`;
  return `<label class="child-option">${select} ${label}</label>${priceHtml}${input.attributesHtml}`;
};

/** Render a sole bookable child as informational and keep auto-select. It
 *  submits no `childQty<parentId>_<childId>` field because the server fold
 *  auto-fills a sole child to the parent quantity. A fixed field over-submits
 *  and fails as "too many". Submitting no quantity keeps it safe without JS.
 *
 * The informational marker still carries the date and span attributes
 * ({@link childDateAttrs}). A group page's client script can then flag a
 * parent whose sole child does not serve the chosen date before submit. */
const renderSoleChildOption = (input: ChildOptionInput): string => {
  const { dateAttrs, listing, namedLabel, parentId, priceHtml } =
    childOptionParts(input);
  const visible = !listing.hidden;
  return `<p class="child-option child-sole" data-sole-parent="${parentId}" data-sole-child="${listing.id}"${dateAttrs}>${visible ? namedLabel : ""}</p>${priceHtml}${visible ? input.attributesHtml : ""}`;
};

/**
 * Render the per-parent child block with a `childQty<parentId>_<childId>`
 * select per child and quantity guidance with a live "X of Q chosen" hint.
 * Also renders pay-more price inputs and deduped non-required questions. A
 * sole bookable child renders as informational (see
 * {@link renderSoleChildOption}). Returns empty string when there are no
 * children. Requiredness and totals are enforced server-side.
 */
export const renderChildBlock = (
  parentInfo: TicketListing,
  ctx: ChildRenderCtx,
): string => {
  const parent = parentInfo.listing;
  const parentId = parent.id;
  const children = ctx.children.get(parentId);
  if (!children || children.length === 0) return "";
  const bookable = children.filter(childCanBeBooked);
  // The parent's effective max is the per-parent total ceiling. Each child
  // select is also capped by its own parent+child order capacity below.
  const total = childLimitedMax(parentInfo, ctx);
  // A sole bookable child is auto-selected by the fold, so the buyer makes no
  // choice. Suppress the legend and total guidance so the child shows its name
  // directly.
  const sole = bookable.length === 1;
  // Hide prices across the block when every bookable child is free (£0). A
  // solo free child drops "(£0)", and an all-free selector drops all prices.
  // One paid sibling keeps all prices (including £0) so the buyer can compare.
  const showZero = !bookable.every(
    (child) => childPriceMinor(child.listing, parent) === 0,
  );
  const isSole = (child: TicketListing): boolean =>
    bookable.length === 1 && bookable[0]!.listing.id === child.listing.id;
  const optionInput = (child: TicketListing): ChildOptionInput => ({
    attributesHtml: renderListingAttributes(
      ctx.attributesByListing.get(child.listing.id),
    ),
    child,
    childDatesById: ctx.childDatesById,
    parent,
    showZero,
  });
  const options = children
    .map((child) =>
      isSole(child)
        ? renderSoleChildOption(optionInput(child))
        : renderChildOption(
            optionInput(child),
            Math.min(
              total,
              childTicketLimit(
                parentInfo,
                child,
                groupCapacityInfo(
                  ctx.groupRemainingByGroupId,
                  ctx.groupIdsByListingId,
                ),
              ),
            ),
          ),
    )
    .join("");
  const questionsHtml = children
    .map((child) => {
      const toRender = childQuestionsToRender(child.listing.id, ctx);
      for (const q of toRender) ctx.rendered.add(q.id);
      return toRender
        .map((q) =>
          String(
            renderQuestion(
              q,
              false,
              ctx.questionListingMap?.get(q.id)?.join(" "),
            ),
          ),
        )
        .join("");
    })
    .join("");
  // The guidance stays true before the buyer chooses a parent quantity. The
  // live hint supplies the exact target. A sole child needs no choice or guidance.
  const note = sole
    ? ""
    : `<p class="child-total-note" data-child-total="${parentId}">` +
      `${escapeHtml(t("public.ticket.choose_total"))} ` +
      `<span class="child-total-hint" data-child-hint="${parentId}"></span></p>`;
  const legend = sole
    ? ""
    : `<legend>${escapeHtml(
        t("public.ticket.choose_option", { name: parent.name }),
      )}</legend>`;
  return (
    `<fieldset class="child-selector" data-parent-id="${parentId}">` +
    `${legend}${note}${options}${questionsHtml}</fieldset>`
  );
};
