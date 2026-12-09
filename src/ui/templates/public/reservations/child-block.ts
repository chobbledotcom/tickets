// effects: pure

import {
  type ChildDatesByDayCount,
  childCanBeBooked,
  dayCountsChildSupports,
  encodeChildDatesByDayCount,
  type TicketListing,
} from "#booking/model.ts";
import { childTicketLimit, groupCapacityInfo } from "#booking/package-cap.ts";
import { childPriceFieldName, childQuantityFieldName } from "#booking/tree.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { pairKey } from "#shared/keys.ts";
import { firstOf } from "#shared/required-value.ts";
import { renderListingAttributes } from "#templates/public/listing-attributes.ts";
import type { ListingWithCount } from "#types";
import {
  childBlockQuestions,
  childLimitedMax,
  childPriceLabel,
  childPriceMinor,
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
  const dates = childDatesById.get(pairKey(parentId, child.listing.id));
  const dayCounts = dayCountsChildSupports(child);
  return compact([
    dates !== undefined
      ? ` data-child-dates="${escapeHtml(encodeChildDatesByDayCount(dates))}"`
      : null,
    dayCounts !== null
      ? ` data-child-spans="${escapeHtml(dayCounts.join(","))}"`
      : null,
  ]).join("");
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

type ChildOptionInput = {
  parent: ListingWithCount;
  child: TicketListing;
  childDatesById: ReadonlyMap<string, ChildDatesByDayCount>;
  showZero: boolean;
  attributesHtml: string;
};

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

/** Render a selectable child row, or a disabled zero select when unbookable.
 *  The select stays non-required because the server fold validates the
 *  per-parent total. Bookable rows carry {@link childDateAttrs} for the
 *  compatibility script. */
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
): { html: string; rendered: Set<number> } => {
  const parent = parentInfo.listing;
  const parentId = parent.id;
  const children = ctx.children.get(parentId);
  if (!children || children.length === 0) {
    return { html: "", rendered: ctx.rendered };
  }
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
  const soleChildId = sole
    ? firstOf(bookable, "Sole bookable child missing")[0].listing.id
    : null;
  const isSole = (child: TicketListing): boolean =>
    child.listing.id === soleChildId;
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
  const { questions, rendered } = childBlockQuestions(children, ctx);
  const questionsHtml = questions
    .map((q) =>
      String(
        renderQuestion(q, false, ctx.questionListingMap?.get(q.id)?.join(" ")),
      ),
    )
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
  return {
    html:
      `<fieldset class="child-selector" data-parent-id="${parentId}">` +
      `${legend}${note}${options}${questionsHtml}</fieldset>`,
    rendered,
  };
};
