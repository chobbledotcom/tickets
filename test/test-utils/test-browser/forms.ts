/** The controls a form owns and the values it sends without a submit button. */
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";

export type FormEntry = [name: string, value: string];

const CONTROL_SELECTOR = "input, select, textarea, button";
type FormControl =
  | HTMLInputElement
  | HTMLSelectElement
  | HTMLTextAreaElement
  | HTMLButtonElement;

const isForm = (root: ParentNode): root is HTMLFormElement =>
  root.nodeName === "FORM";

const treeOf = (form: HTMLFormElement): ParentNode => {
  let root: ParentNode = form;
  while (root.parentNode) root = root.parentNode;
  return root;
};

/** A form attribute refers to the first element with that ID in the same tree. */
const isIdTarget = (root: ParentNode, form: HTMLFormElement): boolean => {
  if ("getElementById" in root) {
    return (
      (root as Document | DocumentFragment).getElementById(form.id) === form
    );
  }
  const element = root as Element;
  const first =
    element.id === form.id
      ? element
      : [...element.querySelectorAll("[id]")].find(
          (candidate) => candidate.id === form.id,
        );
  return first === form;
};

/** Include external controls in page order, but not controls that name another form. */
export const controlsIn = (scope: PageScope): Element[] => {
  const root = pageRoot(scope);
  if (!isForm(root)) return [...root.querySelectorAll(CONTROL_SELECTOR)];
  const tree = root.id ? treeOf(root) : root;
  const acceptsExternal =
    root.id !== "" &&
    tree.querySelector("[form]") !== null &&
    isIdTarget(tree, root);
  const search = acceptsExternal ? tree : root;
  const owned: Element[] = [];
  for (const control of search.querySelectorAll<FormControl>(
    CONTROL_SELECTOR,
  )) {
    const id = control.getAttribute("form");
    if (
      id === null ? control.form === root : acceptsExternal && id === root.id
    ) {
      owned.push(control);
    }
  }
  return owned;
};

/** Each disabled fieldset exempts only the descendants of its own first legend. */
export const isDisabled = (control: Element): boolean => {
  if (control.hasAttribute("disabled")) return true;
  if (control.localName === "option" && control.closest("optgroup[disabled]")) {
    return true;
  }
  for (
    let group = control.parentElement?.closest("fieldset[disabled]");
    group;
    group = group.parentElement?.closest("fieldset[disabled]")
  ) {
    const legend = [...group.children].find(
      (child) => child.localName === "legend",
    );
    if (!legend?.contains(control)) return true;
  }
  return false;
};

export const usableInputsOfKind = (
  scope: PageScope,
  kind: string,
): HTMLInputElement[] =>
  controlsIn(scope).filter(
    (control): control is HTMLInputElement =>
      control.localName === "input" &&
      (control as HTMLInputElement).type.toLowerCase() === kind &&
      !!control.getAttribute("name") &&
      !isDisabled(control),
  );

export const optionValue = (option: Element): string =>
  option.getAttribute("value") ??
  option.textContent.replace(/[\t\n\f\r ]+/g, " ").replace(/^ | $/g, "");

/** An explicit disabled choice sends nothing, even when another option is enabled. */
export const selectedOptionsOf = (select: Element): Element[] => {
  const options = [...select.querySelectorAll("option")];
  const marked = options.filter((option) => option.hasAttribute("selected"));
  if (select.hasAttribute("multiple"))
    return marked.filter((option) => !isDisabled(option));
  const selected =
    marked.at(-1) ?? options.find((option) => !isDisabled(option));
  return selected && !isDisabled(selected) ? [selected] : [];
};

const inputEntries = (input: HTMLInputElement, name: string): FormEntry[] => {
  const type = input.type.toLowerCase();
  if (["button", "file", "image", "reset", "submit"].includes(type)) return [];
  if (type === "checkbox" || type === "radio") {
    return input.checked ? [[name, input.getAttribute("value") ?? "on"]] : [];
  }
  return [[name, input.value]];
};

const controlEntries = (control: Element): FormEntry[] => {
  const name = control.getAttribute("name");
  if (!name || isDisabled(control) || control.closest("datalist")) return [];
  switch (control.localName) {
    case "input":
      return inputEntries(control as HTMLInputElement, name);
    case "textarea":
      return [[name, (control as HTMLTextAreaElement).value]];
    case "select":
      return selectedOptionsOf(control).map((option) => [
        name,
        optionValue(option),
      ]);
    default:
      return [];
  }
};

export const extractFormEntries = (scope: PageScope): FormEntry[] =>
  controlsIn(scope).flatMap(controlEntries);
