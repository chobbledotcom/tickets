/** One booking form field for each booking line a listing question asks on. */

import type { TicketListing } from "#booking/model.ts";
import type { PackageBundleLimit } from "#booking/package-cap.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  type BookingNode,
  type BookingTree,
  isMemberNodeOf,
} from "#booking/tree.ts";
import type { LineSlot, QuestionWithAnswers } from "#db/question-types.ts";
import {
  inHiddenPackage,
  lineKey,
  lineLabel,
  pageLineNames,
  ticketFieldName,
} from "#db/questions/line-answers.ts";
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

/** The booking lines a buyer can make on the page, in page order. First come
 * the shown paths, then each child under each parent that can carry it. A line
 * of a hidden package is never named. */
export const pageAnswerLines = (input: LinePageInput): PageLine[] => {
  const { childrenByParentId, listings, packageLimits, tree } = input;
  const packages = packageLimits.map(({ pkg }) => pkg);
  const topLevel = tree.nodes
    .filter((node) => node.visibility === "SHOWN")
    .map((node) => topLevelLine(node, input))
    .filter((line) => !inHiddenPackage(line, packages));
  const parents = new Set(topLevel.map(({ listingId }) => listingId));
  const children = [...parents].flatMap((parentId) =>
    (childrenByParentId.get(parentId) ?? []).map(({ listing }) => ({
      listingId: listing.id,
      packageGroupId: 0,
      parentListingId: parentId,
      source: `c:${parentId}:${listing.id}`,
    })),
  );
  const names = pageLineNames({ childrenByParentId, listings, packages });
  return [...topLevel, ...children].map((line) => ({
    ...line,
    label: lineLabel(line, names),
  }));
};

/** The field for one line, visible only while that line is booked. */
const lineField = (
  question: QuestionWithAnswers,
  line: PageLine,
): JSX.Element => {
  const name = ticketFieldName(question.id, { ...line, unit: 0 });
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
