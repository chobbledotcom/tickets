/** Resolve a submission from the controls on the served page. */
import {
  controlsIn,
  extractFormEntries,
  type FormEntry,
  isDisabled,
  usableInputsOfKind,
} from "#test-utils/test-browser/forms.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import { pageText, pageTextExcept } from "#test-utils/test-browser/parsing.ts";

export interface SelectedForm {
  action: string;
  button?: HTMLButtonElement | HTMLInputElement | undefined;
  form: HTMLFormElement;
  method: string;
}

const formsOn = (
  scope: PageScope,
  requireAction: boolean,
): HTMLFormElement[] => {
  const root = pageRoot(scope);
  const selector = requireAction ? "form[action]" : "form";
  if (root.nodeName === "FORM") {
    const form = root as HTMLFormElement;
    return form.matches(selector) ? [form] : [];
  }
  return [...root.querySelectorAll<HTMLFormElement>(selector)];
};

/** Strict lookup requires the form action. A request can instead match the button's action. */
const selection = (
  form: HTMLFormElement,
  button?: SelectedForm["button"],
): SelectedForm => ({
  action: button?.getAttribute("formaction") ?? form.getAttribute("action")!,
  button,
  form,
  method: (
    button?.getAttribute("formmethod") ??
    form.getAttribute("method") ??
    "get"
  ).toLowerCase(),
});

export const selectedEntries = (selected: SelectedForm): FormEntry[] => {
  const entries = extractFormEntries(selected.form);
  const button = selected.button;
  if (button?.name) {
    entries.push([button.name, button.getAttribute("value") ?? ""]);
  }
  return entries;
};

const buttonType = (button: Element): string =>
  (button.getAttribute("type") ?? "").toLowerCase();

const isButton = (
  control: Element,
): control is HTMLButtonElement | HTMLInputElement =>
  control.localName === "button" ||
  (control.localName === "input" &&
    ["button", "reset", "submit"].includes(buttonType(control)));

const submits = (button: Element): boolean => {
  const type = buttonType(button);
  return button.localName === "button"
    ? type !== "button" && type !== "reset"
    : type === "submit";
};

export const submittersOf = (
  form: HTMLFormElement,
): (HTMLButtonElement | HTMLInputElement)[] =>
  controlsIn(form).filter(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      isButton(control) && submits(control) && !isDisabled(control),
  );

const buttonLabel = (button: HTMLButtonElement | HTMLInputElement): string => {
  if (button.localName === "button") return pageText(button);
  const type = button.type.toLowerCase();
  return button.getAttribute("value") ?? (type === "button" ? "" : type);
};

type Refusal = "switched off" | "sends nothing" | "on no button";

const noWayToPress = (
  forms: HTMLFormElement[],
  text: string,
  refusal: Refusal | null,
): Error => {
  if (refusal === "on no button") {
    return new Error(`"${text}" is on a form, but on none of its buttons`);
  }
  if (refusal) {
    const reason = refusal === "switched off" ? "is switched off" : refusal;
    return new Error(`The "${text}" button ${reason}`);
  }
  const available = forms.map(
    (form) => `  action="${form.getAttribute("action")}"`,
  );
  return new Error(
    `No form found with button text "${text}". Available forms:\n${available.join("\n")}`,
  );
};

const rendersEveryField = (controls: Element[], names: string[]): boolean =>
  names.every((name) =>
    controls.some(
      (control) =>
        !isButton(control) &&
        control.getAttribute("name") === name &&
        !isDisabled(control),
    ),
  );

/** Prefer forms that offer every field. Only use the others if no form offers them all. */
function* candidatesFor(forms: HTMLFormElement[], fields: string[]) {
  const others: { form: HTMLFormElement; controls: Element[] }[] = [];
  let found = false;
  for (const form of forms) {
    const controls = controlsIn(form);
    if (rendersEveryField(controls, fields)) {
      found = true;
      yield { controls, form };
    } else if (!found) {
      others.push({ controls, form });
    }
  }
  if (!found) yield* others;
}

const pressByLabel = (
  form: HTMLFormElement,
  controls: Element[],
  text: string,
): SelectedForm | Refusal | null => {
  let refusal: Refusal | null = null;
  let hasSubmitter = false;
  for (const button of controls) {
    if (!isButton(button)) continue;
    const sends = submits(button);
    hasSubmitter ||= sends;
    if (!buttonLabel(button).toLowerCase().includes(text)) continue;
    if (isDisabled(button)) refusal = "switched off";
    else if (sends) return selection(form, button);
    else refusal ??= "sends nothing";
  }
  if (refusal) return refusal;
  // An external button can sit inside a different form. Its label is not that form's prose.
  const words = pageTextExcept(
    form,
    (node) =>
      node.hasAttribute("form") &&
      ["button", "select", "textarea"].includes(node.localName) &&
      !controls.includes(node),
  );
  if (!words.toLowerCase().includes(text)) return null;
  return hasSubmitter ? "on no button" : selection(form);
};

export const selectForm = (
  scope: PageScope,
  buttonText?: string,
  fieldNames: string[] = [],
): SelectedForm => {
  const forms = formsOn(scope, true);
  if (!buttonText) {
    const first = forms[0];
    if (!first) throw new Error("No forms found on the current page");
    return selection(first);
  }
  const text = buttonText.toLowerCase();
  let refusal: Refusal | null = null;
  for (const { form, controls } of candidatesFor(forms, fieldNames)) {
    const result = pressByLabel(form, controls, text);
    if (result === null) continue;
    if (typeof result !== "string") return result;
    if (refusal === null || result !== "on no button") {
      refusal = result;
    }
  }
  throw noWayToPress(forms, buttonText, refusal);
};

const postFrom = (
  forms: HTMLFormElement[],
  action: string,
): SelectedForm | null => {
  for (const form of forms) {
    for (const button of submittersOf(form)) {
      const selected = selection(form, button);
      if (selected.action === action && selected.method === "post")
        return selected;
    }
  }
  return null;
};

export const wayToPost = (
  scope: PageScope,
  action: string,
): SelectedForm | null => postFrom(formsOn(scope, true), action);

export const theWayToPost = (
  scope: PageScope,
  action: string,
): SelectedForm => {
  const forms = formsOn(scope, true);
  const found = postFrom(forms, action);
  if (found) return found;
  const declared = forms.find((form) => form.getAttribute("action") === action);
  if (!declared) throw new Error(`No form on this page posts to "${action}"`);
  if (!submittersOf(declared).length) {
    throw new Error(`The form that posts to "${action}" cannot be submitted`);
  }
  throw new Error(`No button on the form at "${action}" posts there`);
};

/** The request driver can post a declared form directly, with no button press. */
export const selectForRequest = (
  scope: PageScope,
  action: string,
): SelectedForm => {
  const forms = formsOn(scope, false);
  const own = forms.find((form) => form.getAttribute("action") === action);
  if (own) return selection(own);
  for (const form of forms) {
    const button = submittersOf(form).find(
      (control) => control.getAttribute("formaction") === action,
    );
    if (button) return selection(form, button);
  }
  const offered = forms
    .map((form) => form.getAttribute("action") ?? "(none)")
    .join(", ");
  throw new Error(
    `The page offers no form with action "${action}". Forms: ${offered || "none"}.`,
  );
};

export const ALL_CHECKBOXES = "__ALL_CHECKBOXES__";

export const appendFormValue = (
  params: URLSearchParams,
  key: string,
  value: string | string[],
  scope: PageScope,
): void => {
  params.delete(key);
  if (value === ALL_CHECKBOXES) {
    for (const checkbox of usableInputsOfKind(scope, "checkbox")) {
      if (checkbox.name === key)
        params.append(key, checkbox.getAttribute("value") ?? "on");
    }
  } else if (Array.isArray(value)) {
    for (const item of value) params.append(key, item);
  } else {
    params.append(key, value);
  }
};
