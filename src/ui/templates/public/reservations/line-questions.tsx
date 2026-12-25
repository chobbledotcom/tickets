// effects: pure
/** The booking form fields for a question that asks for each booking line, or
 * for each ticket of a line. The question has one field group. It has a field
 * for each line that the page can book, or for each ticket that a line takes
 * when the page opens. */

import { childCanBeBooked, type TicketListing } from "#booking/model.ts";
import {
  type PackageBundleLimit,
  packageBundleMinimum,
} from "#booking/package-cap.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  type BookingNode,
  type BookingTree,
  isMemberNodeOf,
  shownListingIds,
} from "#booking/tree.ts";
import type { LineSlot, QuestionWithAnswers } from "#db/question-types.ts";
import {
  asksEachTicket,
  buyerSeesLine,
  lineFieldName,
  lineKey,
  lineLabel,
  pageLineNames,
  unitsAsked,
} from "#db/questions/line-answers.ts";
import { requiredMapValue, sum, uniqueBy } from "#fp";
import { t, tWithHoles } from "#i18n";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { firstOf } from "#shared/required-value.ts";
import { questionFieldset } from "#templates/components/question-text.tsx";
import {
  answerCount,
  restoredChildQty,
  restoredPackageQuantity,
  restoredQuantity,
} from "./quantities.ts";
import type { BookingPrefill } from "./types.ts";

/** The page control that a line's quantity comes from, for the visibility
 * script:
 * - `q:<listing>`: a listing's own quantity
 * - `p:<package>:<fixed>`: a package count times the member's fixed quantity
 * - `c:<parent>:<child>`: a child's quantity under one parent */
type LineSource =
  | `q:${number}`
  | `p:${number}:${number}`
  | `c:${number}:${number}`;

/** A booking line before its words: its slot, its cap, its count when the
 * page opens, and the control of its quantity.
 * Each line comes from one page path: a package member that is a child of a
 * page parent is not offered in the package. */
type LineShape = LineSlot & {
  cap: number;
  selected: number;
  source: LineSource;
};

/** A booking line that the page can make, with its words. */
export type PageLine = LineShape & { label: string };

/** What the page knows about its listings, packages and children, and what
 * its quantity controls hold when it opens. */
export type LinePageInput = {
  childrenByParentId: ReadonlyMap<number, TicketListing[]>;
  hideQuantity: boolean;
  listings: readonly TicketListing[];
  packageLimits: readonly PackageBundleLimit<PagePackage>[];
  prefill: BookingPrefill | undefined;
  /** The most tickets that the quantity control of a listing's own row
   * offers, as the page's listing area clamps it to its children. */
  quantityMaxFor: (info: TicketListing) => number;
  tree: BookingTree;
};

/** The page facts that each top-level node reads, made once for each page. */
type TopLevelPage = LinePageInput & {
  listingById: ReadonlyMap<number, TicketListing>;
  minimumById: ReadonlyMap<number, number>;
};

/** The package a top-level node books through, or 0 for its own row. */
const packageOf = (
  node: BookingNode,
  packageLimits: LinePageInput["packageLimits"],
): PackageBundleLimit<PagePackage> | undefined =>
  packageLimits.find(({ pkg }) => isMemberNodeOf(pkg.groupId)(node));

/** The count that a listing's own row opens with, as its control restores
 * it up to `most`. A page that hides the count books one ticket of each row
 * that has space. */
const ownSelected = (
  info: TicketListing,
  most: number,
  page: TopLevelPage,
): number =>
  page.hideQuantity
    ? Math.min(1, info.maxPurchasable)
    : answerCount(
        restoredQuantity(
          info.listing.id,
          page.prefill?.listings.get(info.listing.id),
          most,
          info.listing.minQuantity,
        ),
      );

/** The slot, cap and opening count of one top-level node. */
const topLevelLine = (node: BookingNode, page: TopLevelPage): LineShape => {
  const bundle = packageOf(node, page.packageLimits);
  const info = requiredMapValue(page.listingById, node.listingId);
  const fixed =
    bundle === undefined || node.quantityRule.kind !== "FIXED"
      ? null
      : { ...bundle, qty: node.quantityRule.qty };
  const most = page.quantityMaxFor(info);
  return {
    cap: fixed === null ? most : fixed.qty * fixed.limit,
    listingId: node.listingId,
    packageGroupId: bundle === undefined ? 0 : bundle.pkg.groupId,
    parentListingId: 0,
    selected:
      fixed === null
        ? ownSelected(info, most, page)
        : fixed.qty *
          answerCount(
            restoredPackageQuantity(
              fixed.pkg.groupId,
              fixed.limit,
              packageBundleMinimum(fixed.pkg.quantities, page.minimumById),
            ),
          ),
    source:
      fixed === null
        ? `q:${node.listingId}`
        : `p:${fixed.pkg.groupId}:${fixed.qty}`,
  };
};

/** The child that a parent books with no choice: its one child that can be
 * booked. A parent with more children has none. */
const soleChildIdOrNull = (
  children: readonly TicketListing[],
): number | null => {
  const bookable = children.filter(childCanBeBooked);
  return bookable.length === 1
    ? firstOf(bookable, "Sole bookable child missing")[0].listing.id
    : null;
};

/** The child lines under one parent. A child line takes as many tickets as
 * the parent's lines can. A sole child takes every parent ticket, and any
 * other child takes the count its control opens with while the parent is
 * in the order. */
const childLines = (
  parentId: number,
  parentLines: readonly LineShape[],
  children: readonly TicketListing[],
): LineShape[] => {
  const cap = sum(parentLines.map((line) => line.cap));
  const parentTickets = sum(parentLines.map((line) => line.selected));
  const sole = soleChildIdOrNull(children);
  return children.map(({ listing }) => ({
    cap,
    listingId: listing.id,
    packageGroupId: 0,
    parentListingId: parentId,
    selected:
      sole === listing.id || parentTickets === 0
        ? parentTickets
        : answerCount(restoredChildQty(parentId, listing.id, cap)),
    source: `c:${parentId}:${listing.id}`,
  }));
};

/** The booking lines a buyer can make on the page, in page order. First come
 * the top-level paths that {@link buyerSeesLine} keeps, as the booking form
 * does. Then come the children under each parent of those paths. Each parent
 * ticket carries one child. */
export const pageAnswerLines = (input: LinePageInput): PageLine[] => {
  const { childrenByParentId, listings, packageLimits, tree } = input;
  const page: TopLevelPage = {
    ...input,
    listingById: new Map(listings.map((entry) => [entry.listing.id, entry])),
    minimumById: new Map(
      listings.map(({ listing }) => [listing.id, listing.minQuantity]),
    ),
  };
  const packages = packageLimits.map(({ pkg }) => pkg);
  const shownIds = shownListingIds(tree.nodes);
  const topLevel = uniqueBy<LineShape>(lineKey)(
    tree.nodes.map((node) => topLevelLine(node, page)),
  ).filter(buyerSeesLine(packages, shownIds));
  const parents = Map.groupBy(topLevel, ({ listingId }) => listingId);
  const children = [...parents].flatMap(([parentId, parentLines]) =>
    childLines(parentId, parentLines, childrenByParentId.get(parentId) ?? []),
  );
  const names = pageLineNames(
    { childrenByParentId, listings, packages },
    shownIds,
  );
  return [...topLevel, ...children].map((line) => ({
    ...line,
    label: lineLabel(line, names),
  }));
};

const TICKET_LABEL = "questions.line_answer.ticket";

/** The text field for one ticket of one line. The line key and the ticket let
 * the visibility script show the field only while the line takes the ticket.
 * A field keeps the answer that the buyer just sent, unless it is blank. */
const ticketField = (
  question: QuestionWithAnswers,
  line: PageLine,
  unit: number,
  blank = false,
): JSX.Element => {
  const name = lineFieldName(question.id, { ...line, unit });
  return (
    <label
      class="custom-question"
      data-line={lineKey(line)}
      data-source={line.source}
      data-unit={String(unit)}
    >
      <span data-ticket-label="">
        {asksEachTicket(question.answerLevel)
          ? t(TICKET_LABEL, { line: line.label, number: unit + 1 })
          : line.label}
      </span>
      <input
        maxlength={MAX_TEXTAREA_LENGTH}
        name={name}
        type="text"
        value={blank ? "" : savedFormValue(name)}
      />
    </label>
  );
};

/** The fields of one line of a question that asks for each ticket: one for
 * each ticket that the line takes when the page opens. The visibility script
 * copies the blank template for each ticket that the buyer adds, and fills
 * the holes of the label. */
const lineTickets = (
  question: QuestionWithAnswers,
  line: PageLine,
): JSX.Element => (
  <div
    class="line-tickets"
    data-label={tWithHoles(TICKET_LABEL, "line", "number")}
    data-line-label={line.label}
    data-source={line.source}
  >
    {unitsAsked(question.answerLevel, line.selected).map((unit) =>
      ticketField(question, line, unit),
    )}
    <template>{ticketField(question, line, 0, true)}</template>
  </div>
);

/** One question's fields: one for each line it asks, or the tickets of each
 * line. The listing ids let the visibility script show the question only
 * while one of its listings is in the order. The script adds `required`, and
 * the server holds the rule. */
export const renderLineQuestion = (
  question: QuestionWithAnswers,
  lines: readonly PageLine[],
): JSX.Element | null =>
  lines.length === 0
    ? null
    : questionFieldset(
        {
          listingIds: [
            ...new Set(lines.map(({ listingId }) => listingId)),
          ].join(" "),
          q: question,
        },
        lines.map((line) =>
          asksEachTicket(question.answerLevel)
            ? lineTickets(question, line)
            : ticketField(question, line, 0),
        ),
      );
