/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Show a .custom-question only while one of its listings is active. A
 * question without data-listing-ids always shows (single-listing pages).
 *
 * "Active" includes folded children. A question for a child listing shows, and
 * is required, while that child is chosen under an in-cart parent (see
 * selectedListingIds). This mirrors the server, which requires it only then.
 *
 * A booking line field carries the control for its line (`data-source`).
 * Hidden fields are disabled so the form only posts answers for held lines. */
import {
  namedControlQty,
  onSelectionChange,
  parentInCart,
  parentUnits,
  selectedListingIds,
  soleChildId,
} from "./child-selection.ts";

const FIELD_CONTROLS =
  'input[type="radio"], input[type="text"], textarea, select';

/** Whether a line is booked: in its own quantity control, with a package,
 * or under one parent. A sole child is always taken with its parent. */
const lineIsBooked = (source: string): boolean => {
  const [kind = "", first = "", second = ""] = source.split(":");
  if (kind === "q") return namedControlQty(`quantity${first}`) > 0;
  if (kind === "p") return namedControlQty(`packageQuantity${first}`) > 0;
  if (soleChildId(first) === second) return parentUnits(first) > 0;
  return (
    parentInCart(first) && namedControlQty(`childQty${first}_${second}`) > 0
  );
};

/** The text, choice and select controls of one field. */
const controlsOf = (field: HTMLElement) => [
  ...field.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >(FIELD_CONTROLS),
];

/** Show a question while one of its listings is active. The controls of a
 * line field inside it are instead managed by {@link showLine}. */
const showQuestion = (
  field: HTMLElement,
  active: Set<string>,
  lineControls: ReadonlySet<Element>,
) => {
  const listingIds = field.dataset.listingIds!.split(" ");
  const hasSelected = listingIds.some((id) => active.has(id));
  field.hidden = !hasSelected;
  // Drop `required` while the question is hidden so a collapsed control
  // can't silently block form submission.
  for (const control of controlsOf(field)) {
    if (!lineControls.has(control)) control.required = hasSelected;
  }
};

/** Show a line field while its line is booked. */
const showLine = (field: HTMLElement) => {
  const taken = lineIsBooked(field.dataset.source!);
  field.hidden = !taken;
  for (const control of controlsOf(field)) {
    control.disabled = !taken;
    control.required = taken;
  }
};

export const initQuestionVisibility = (): void => {
  const questionFields = document.querySelectorAll<HTMLElement>(
    ".custom-question[data-listing-ids]",
  );
  const lineFields = document.querySelectorAll<HTMLElement>(
    ".custom-question[data-source]",
  );
  if (questionFields.length === 0 && lineFields.length === 0) return;
  const lineControls = new Set<Element>([...lineFields].flatMap(controlsOf));

  const updateVisibility = () => {
    const active = selectedListingIds();
    for (const field of questionFields) {
      showQuestion(field, active, lineControls);
    }
    for (const field of lineFields) showLine(field);
  };
  // Re-run whenever a quantity or per-parent child selection changes.
  onSelectionChange(updateVisibility);
  // Run on load to set initial state
  updateVisibility();
};
