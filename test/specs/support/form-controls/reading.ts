import {
  controlsIn,
  isDisabled,
  optionValue,
  usableInputsOfKind,
} from "#test-utils/test-browser/forms.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";

/** A fieldset can remove a control. Keep an individually disabled control so the story can report why it cannot be used. */
const fieldMatching =
  (selector: string) =>
  (page: PageScope, field: string): Element | null =>
    controlsIn(page).find(
      (control) =>
        control.getAttribute("name") === field &&
        control.matches(selector) &&
        (control.hasAttribute("disabled") || !isDisabled(control)),
    ) ?? null;

export const chooserFor = fieldMatching("select");
export const boxFor = fieldMatching("input,textarea");

const chooserOffered = (page: PageScope, field: string): Element => {
  const chooser = chooserFor(page, field);
  if (!chooser) throw new Error(`The page offers no ${field} to choose`);
  return chooser;
};

/** One choice a dropdown offers: the words somebody reads on the page, and the
 * value picking it sends. */
export interface ChoiceOffered {
  label: string;
  value: string;
}

export const choicesOffered = (
  page: PageScope,
  field: string,
): ChoiceOffered[] =>
  Array.from(
    chooserOffered(page, field).querySelectorAll("option"),
    (option) => ({
      label: (option.getAttribute("label") ?? option.textContent).trim(),
      value: optionValue(option),
    }),
  );

/** The values a dropdown on the page offers. */
export const optionsOffered = (html: PageScope, field: string): string[] =>
  choicesOffered(html, field).map(({ value }) => value);

/** Only an explicit mark shows that the page restored a previous choice. */
export const optionChosen = (page: PageScope, field: string): string | null => {
  const marked = chooserOffered(page, field).querySelector("option[selected]");
  return marked ? optionValue(marked) : null;
};

export const answerTicked = (page: PageScope, field: string): string | null => {
  const picked = usableInputsOfKind(page, "radio").find(
    (input) => input.name === field && input.checked,
  );
  return picked?.value ?? null;
};

/** One checkbox somebody could really tick: which field it belongs to, the
 * value ticking it would send, whether the page has ticked it already, and
 * whether the page insists on it being ticked at all. */
export interface UsableCheckbox {
  field: string;
  insisted: boolean;
  ticked: boolean;
  value: string;
}

export const usableCheckboxesOn = (page: PageScope): UsableCheckbox[] =>
  usableInputsOfKind(page, "checkbox").map((input) => ({
    field: input.name,
    insisted: input.required,
    ticked: input.checked,
    value: input.value,
  }));

export const choicesForQuestion = (page: PageScope, field: string): string[] =>
  usableInputsOfKind(page, "radio")
    .filter((input) => input.name === field)
    .map((input) => input.value);

/** Every checkbox on the page for one field that a person could actually
 * tick. */
const usableCheckboxes = (html: PageScope, field: string): UsableCheckbox[] =>
  usableCheckboxesOn(html).filter((box) => box.field === field);

/** Confirm the page offers a box for this field sending exactly this value —
 * ticking a box nobody is shown would prove nothing. Throws otherwise. */
export const requireCheckboxOffered = (
  html: PageScope,
  field: string,
  value: string,
): void => {
  const offered = usableCheckboxes(html, field).map((box) => box.value);
  if (!offered.includes(value)) {
    throw new Error(
      `The page offers no ${field} box sending "${value}" (offered: ${offered.join(", ") || "none"})`,
    );
  }
};

/** The first box the page offers for one field, or a loud failure — ticking or
 * clearing a box nobody is shown would prove nothing either way. */
export const boxOffered = (html: PageScope, field: string): UsableCheckbox => {
  const box = usableCheckboxes(html, field)[0];
  if (!box) throw new Error(`The page offers no ${field} box to tick`);
  return box;
};

/** The value the page's own box for a field sends when ticked — what a person
 * ticking it would send, rather than a value the caller believes in. Throws
 * when the page offers no such box, so "the box is gone" and "the box sends
 * something else" stay separate failures. */
export const checkboxValueOffered = (html: PageScope, field: string): string =>
  boxOffered(html, field).value;

/** The values a page has already ticked for one field, counting only real
 * checkboxes a person could untick. A day carried by a hidden box instead is
 * left out, because nobody can untick that. */
export const tickedCheckboxes = (html: PageScope, field: string): string[] =>
  usableCheckboxes(html, field)
    .filter(({ ticked }) => ticked)
    .map(({ value }) => value);

/** One row of a list, known by the link that names it: the words on that link,
 * the number in its address, the address itself, and the row's own markup.
 * Anything the row offers — an arrow, a marker, a way in — is read off that
 * markup alone, so a control rendered beside somebody else's row never counts
 * as this one's. */
export interface RowOnList {
  element: HTMLTableRowElement;
  id: number;
  name: string;
  row: string;
  wayIn: string;
}

/** Every row of a list whose name links into it, in the order the page shows
 * them. `wayIn` says what such a link's address looks like, with the row's
 * number as its one captured group. A row rendering no such link is one the
 * person has no way into, so it is not a row they could act on at all. */
export const rowsOnList = (page: PageScope, wayIn: RegExp): RowOnList[] => {
  const rows: RowOnList[] = [];
  for (const element of pageRoot(page).querySelectorAll("tr")) {
    for (const link of element.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if (link.closest("tr") !== element) continue;
      const href = link.getAttribute("href")!;
      const id = href.match(wayIn)?.[1];
      if (!id) continue;
      rows.push({
        element,
        id: Number(id),
        name: pageText(link),
        get row() {
          return element.outerHTML;
        },
        wayIn: href,
      });
      break;
    }
  }
  return rows;
};
