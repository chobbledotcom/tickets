/** One booking form field for each booking line a listing question asks on. */

import type { TicketListing } from "#booking/model.ts";
import type { PackageBundleLimit } from "#booking/package-cap.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  type BookingNode,
  type BookingTree,
  isMemberNodeOf,
  shownListingIds,
} from "#booking/tree.ts";
import type { LineSlot, QuestionWithAnswers } from "#db/question-types.ts";
import {
  buyerSeesLine,
  lineFieldName,
  lineKey,
  lineLabel,
  pageLineNames,
} from "#db/questions/line-answers.ts";
import { uniqueBy } from "#fp";
import { savedFormValue } from "#shared/forms/saved-data.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { questionFieldset } from "#templates/components/question-text.tsx";

/** The page control that a line's quantity comes from, for the visibility
 * script:
 * - `q:<listing>`: a listing's own quantity
 * - `p:<package>`: a package's quantity
 * - `c:<parent>:<child>`: a child's quantity under one parent */
type LineSource = string;

/** A booking line's slot and the control its quantity comes from. A package
 * member that is also a child of a page parent is offered as a child. */
type LineShape = LineSlot & { source: LineSource };

/** A booking line that the page can make, with its words. */
export type PageLine = LineShape & { label: string };

/** What the page knows about its listings, packages and children. */
export type LinePageInput = {
  childrenByParentId: ReadonlyMap<number, TicketListing[]>;
  listings: readonly TicketListing[];
  packageLimits: readonly PackageBundleLimit<PagePackage>[];
  tree: BookingTree;
};

/** The package a top-level node books through, or 0 for its own row. */
const packageOf = (
  node: BookingNode,
  packageLimits: LinePageInput["packageLimits"],
): PackageBundleLimit<PagePackage> | undefined =>
  packageLimits.find(({ pkg }) => isMemberNodeOf(pkg.groupId)(node));

/** The slot and selection control of one shown top-level node. */
const topLevelLine = (
  node: BookingNode,
  { packageLimits }: LinePageInput,
): LineShape => {
  const bundle = packageOf(node, packageLimits);
  const packageGroupId = bundle?.pkg.groupId ?? 0;
  return {
    listingId: node.listingId,
    packageGroupId,
    parentListingId: 0,
    source:
      bundle !== undefined && node.quantityRule.kind === "FIXED"
        ? `p:${packageGroupId}`
        : `q:${node.listingId}`,
  };
};

/** The line of one child under one parent node. */
const childLine = (parent: BookingNode, { listingId }: BookingNode) => ({
  listingId,
  packageGroupId: 0,
  parentListingId: parent.listingId,
  source: `c:${parent.listingId}:${listingId}`,
});

/** The booking lines a buyer can make on the page, in page order. First come
 * the top-level paths, then each child under each parent. The page asks about
 * the lines that {@link buyerSeesLine} keeps, as the booking form does. */
export const pageAnswerLines = (input: LinePageInput): PageLine[] => {
  const { childrenByParentId, listings, packageLimits, tree } = input;
  const packages = packageLimits.map(({ pkg }) => pkg);
  const shownIds = shownListingIds(tree.nodes);
  const names = pageLineNames(
    { childrenByParentId, listings, packages },
    shownIds,
  );
  const lines = uniqueBy<LineShape>(lineKey)([
    ...tree.nodes.map((node) => topLevelLine(node, input)),
    ...tree.nodes.flatMap((node) =>
      node.children.map((child) => childLine(node, child)),
    ),
  ]);
  return lines.filter(buyerSeesLine(packages, shownIds)).map((line) => ({
    ...line,
    label: lineLabel(line, names),
  }));
};

/** The field for one line, visible only while that line is booked. */
const lineField = (
  question: QuestionWithAnswers,
  line: PageLine,
): JSX.Element => {
  const name = lineFieldName(question.id, line);
  return (
    <label
      class="custom-question"
      data-line={lineKey(line)}
      data-source={line.source}
    >
      {line.label}
      <input
        maxlength={MAX_TEXTAREA_LENGTH}
        name={name}
        type="text"
        value={savedFormValue(name)}
      />
    </label>
  );
};

/** One field for each line the question asks. The visibility script marks an
 * active line's field required, and the server checks the same rule. */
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
        lines.map((line) => lineField(question, line)),
      );
