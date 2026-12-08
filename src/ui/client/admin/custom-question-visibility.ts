// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Show a .custom-question only while one of its listings is active. A
 * question without data-listing-ids always shows (single-listing pages).
 *
 * "Active" includes folded children. A question for a child listing shows, and
 * is required, while that child is chosen under an in-cart parent (see
 * selectedListingIds). This mirrors the server, which requires it only then.
 *
 * A field for one ticket of one booking line carries `data-unit` and the
 * control of its line's quantity (`data-source`). It shows while the line
 * takes that ticket. A hidden one is disabled, so the form never posts an
 * answer for a ticket that the order does not take. */
import { range } from "#fp";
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

const LINE_FIELDS = ".custom-question[data-source]";

type SourceKind = "q" | "p" | "c";

/** Quantity readers keyed by the `data-source` prefix emitted by the server. */
const SOURCE_QTY: Record<
  SourceKind,
  (first: string, second: string) => number
> = {
  c: (parentId, childId) =>
    soleChildId(parentId) === childId
      ? parentUnits(parentId)
      : parentInCart(parentId)
        ? namedControlQty(`childQty${parentId}_${childId}`)
        : 0,
  p: (groupId, fixed) =>
    namedControlQty(`packageQuantity${groupId}`) * Number(fixed),
  q: (listingId) => namedControlQty(`quantity${listingId}`),
};

/** How many tickets a line takes from its source. Reads a listing's quantity,
 * a package count times the member's fixed quantity, or a child's quantity
 * under one parent. A parent's sole child takes all of the parent's tickets. A
 * child takes none while its parent is not in the cart, as the order books
 * none. */
const sourceQty = (source: string): number => {
  const [kind = "", first = "", second = ""] = source.split(":");
  return Object.hasOwn(SOURCE_QTY, kind)
    ? SOURCE_QTY[kind as SourceKind](first, second)
    : 0;
};

/** The text, choice and select controls of one field. */
const controlsOf = (field: HTMLElement) => [
  ...field.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >(FIELD_CONTROLS),
];

/** Show a question while one of its listings is active. A ticket field inside
 * it keeps its own state, so its controls are left to {@link showLine}. */
const showQuestion = (
  field: HTMLElement,
  active: Set<string>,
  lineControls: ReadonlySet<Element>,
) => {
  const listingIds = field.dataset.listingIds!.split(" ");
  const hasSelected = listingIds.some((id) => active.has(id));
  field.hidden = !hasSelected;
  // Drop `required` while the question is hidden so a collapsed control
  // cannot silently block form submission.
  for (const control of controlsOf(field)) {
    if (!lineControls.has(control)) control.required = hasSelected;
  }
};

/** Show a ticket field while its line takes the ticket. */
const showLine = (field: HTMLElement) => {
  const taken = sourceQty(field.dataset.source!) > Number(field.dataset.unit);
  // single-assignment-ignore: the page element holds this state
  field.hidden = !taken;
  for (const control of controlsOf(field)) {
    // single-assignment-ignore: the form control holds this state
    control.disabled = !taken;
    // single-assignment-ignore: the form control holds this state
    control.required = taken;
  }
};

/** A blank field for one ticket of a group's line, copied from its template.
 * The group's label keeps the `{number}` and `{line}` holes open. The line
 * name goes in last, so a name that holds a hole stays as it is. */
const newTicketField = (group: HTMLElement, unit: number): HTMLElement => {
  const template = group.querySelector("template")!;
  const field = document.importNode(
    template.content.firstElementChild as HTMLElement,
    true,
  );
  // single-assignment-ignore: the new page element holds this state
  field.dataset.unit = String(unit);
  // single-assignment-ignore: the new page element holds this state
  field.querySelector("[data-ticket-label]")!.textContent = group.dataset
    .label!.replace("{number}", String(unit + 1))
    .replace("{line}", () => group.dataset.lineLabel!);
  const input = field.querySelector("input")!;
  // single-assignment-ignore: the new form control holds this state
  input.name = input.name.replace(/\d+$/u, String(unit));
  return field;
};

/** Give a `.line-tickets` group a field for each ticket that its line
 * takes. The page sends a field only for each ticket that the line takes
 * when it opens. The fields of a group are its first tickets in order, so a
 * group adds only at its end. A lower count keeps each field and its typed
 * answer, because a date change can set a count to zero for a moment.
 * {@link showLine} hides and disables the extra fields. */
const matchTickets = (group: HTMLElement) => {
  const wanted = sourceQty(group.dataset.source!);
  const fields = group.querySelectorAll(LINE_FIELDS);
  const template = group.querySelector("template")!;
  for (const unit of range(fields.length, wanted)) {
    template.before(newTicketField(group, unit));
  }
};

export const initQuestionVisibility = (): void => {
  const questionFields = document.querySelectorAll<HTMLElement>(
    ".custom-question[data-listing-ids]",
  );
  const ticketGroups = document.querySelectorAll<HTMLElement>(".line-tickets");
  // A group of ticket fields always sits inside a question.
  if (
    questionFields.length === 0 &&
    document.querySelector(LINE_FIELDS) === null
  )
    return;

  const updateVisibility = () => {
    for (const group of ticketGroups) matchTickets(group);
    const lineFields = document.querySelectorAll<HTMLElement>(LINE_FIELDS);
    const lineControls = new Set<Element>([...lineFields].flatMap(controlsOf));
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
