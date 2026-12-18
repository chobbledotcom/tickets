// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Tiny browser-side DOM helpers shared by the hand-built client widgets (the
 * order cart, the markdown toolbar). Kept dependency-free so it can be bundled
 * into any client entry point.
 */

export const onFormEdit = (form: HTMLFormElement, update: () => void): void => {
  form.addEventListener("input", update);
  form.addEventListener("change", update);
};

/** Run `handler` when Enter is pressed inside `element`, stopping default submit. */
export const onEnterKey = (element: HTMLElement, handler: () => void): void => {
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    handler();
  });
};

/** Apply typed properties to an existing DOM element and return it. */
export const setDomProps = <TElement extends Element>(
  element: TElement,
  props: Partial<TElement>,
): TElement => Object.assign(element, props);

/** Create an HTML element with optional initial properties. */
export const createElement = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  props: Partial<HTMLElementTagNameMap[Tag]> = {},
): HTMLElementTagNameMap[Tag] =>
  setDomProps(document.createElement(tag), props);

/** Create an HTML element carrying text and an optional CSS class. */
export const textElement = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  textContent: string,
  className?: string,
): HTMLElementTagNameMap[Tag] => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = textContent;
  return element;
};

/** Form controls and options that accept a string `.value`. */
type ValueControl =
  | HTMLInputElement
  | HTMLOptionElement
  | HTMLSelectElement
  | HTMLTextAreaElement;

/** Set the string value of a form control or option element. */
export const setValue = (control: ValueControl, value: string): void => {
  setDomProps(control, { value });
};

/** Set a form control's value and dispatch a bubbling event so listeners sync. */
export const setValueAndNotify = (
  control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
  eventType: "change" | "input" = "input",
): void => {
  setValue(control, value);
  control.dispatchEvent(new Event(eventType, { bubbles: true }));
};

/** Navigate the current window to `href`. */
export const navigateTo = (href: string): void => {
  // single-assignment-ignore: browser navigation sets location.href
  location.href = href;
};

/** Create a `<button type="button">` with the given class, ready to fill in. */
export const createButton = (className: string): HTMLButtonElement =>
  createElement("button", { className, type: "button" });

/** Create a `<button type="button">` showing `label`. */
export const labeledButton = (
  label: string,
  className = "",
): HTMLButtonElement =>
  createElement("button", { className, textContent: label, type: "button" });

/** Create a hidden form input carrying its name and value. */
export const createHiddenInput = (
  name: string,
  value: string,
): HTMLInputElement => createElement("input", { name, type: "hidden", value });

/** Create a thumbnail picture, with its loading hint and no alt text. */
export const createThumbnail = (
  src: string,
  loading: "eager" | "lazy",
): HTMLImageElement => createElement("img", { alt: "", loading, src });

/** Callback run for each element that matches a CSS selector. */
type ElementCallback<TElement extends Element> = (element: TElement) => void;

/** Build an initializer that runs a handler when a click lands on or inside an
 *  element that matches `selector`. The handler stops the click's own action
 *  first. */
export const clickDelegate =
  <TElement extends Element>(
    selector: string,
    handler: ElementCallback<TElement>,
  ) =>
  (): void => {
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const element = target.closest<TElement>(selector);
      if (element === null) return;
      event.preventDefault();
      handler(element);
    });
  };

/** Find the CSRF token for the form an element belongs to. */
export const csrfTokenFor = (element: Element): string =>
  element
    .closest("form")
    ?.querySelector<HTMLInputElement>('input[name="csrfToken"]')?.value ?? "";

/** Read the page-level CSRF token from `<meta name="csrf-token">`. */
export const metaCsrfToken = (): string =>
  requiredChild<HTMLMetaElement>(document, 'meta[name="csrf-token"]').content;

/** The request never reached the server: the device has no connection. */
export class NetworkError extends Error {}

/** Fetch one request. A request that never reached the server, or one the
 *  page stopped, throws `NetworkError`. Any answer, a refusal included,
 *  comes back. */
export const fetchOrNetworkError = async (
  url: string,
  init?: RequestInit,
): Promise<Response> => {
  try {
    return await fetch(url, init);
  } catch (cause) {
    throw new NetworkError(`The request to ${url} never reached the server`, {
      cause,
    });
  }
};

/** How a POST reaches the server. */
type Send = (url: string, init: RequestInit) => Promise<Response>;

/** POST a request and read the JSON answer. Every client POST that wants JSON
 *  back ends here. */
export const postForJson = async (
  path: string,
  request: RequestInit,
  send: Send = fetch,
) => {
  const res = await send(path, { ...request, method: "POST" });
  return res.json();
};

/** How a JSON write goes out: its body, the content type, and any headers
 *  the caller adds beside them. */
export const jsonWrite = (
  body: unknown,
  headers: Record<string, string> = {},
): RequestInit => ({
  body: JSON.stringify(body),
  headers: { "content-type": "application/json", ...headers },
});

/** The request of one JSON POST that carries the page's CSRF token. */
export const jsonPostInit = (
  csrfToken: string,
  body: unknown,
): RequestInit => ({
  ...jsonWrite(body, { "x-csrf-token": csrfToken }),
  method: "POST",
});

/** The server answered, but not in JSON: its temporary error page, say.
 *  The answer carries no decision the page can read. */
export class UnreadableAnswerError extends Error {}

/** Send through `send`, then refuse an answer that is not JSON with
 *  `UnreadableAnswerError`. */
const sendForJsonAnswer =
  (send: Send): Send =>
  async (url, init) => {
    const res = await send(url, init);
    if (!res.headers.get("content-type")?.includes("application/json")) {
      throw new UnreadableAnswerError(
        `The request to ${url} answered ${res.status} without JSON`,
      );
    }
    return res;
  };

/** POST one JSON body with the page's CSRF token, and read the JSON answer.
 *  The door's scan API talks this way. A request that never reached the
 *  server throws `NetworkError`, and an answer that is not JSON throws
 *  `UnreadableAnswerError`, so the door can queue or say so. */
export const postJson = (path: string, csrfToken: string, body: unknown) =>
  postForJson(
    path,
    jsonPostInit(csrfToken, body),
    sendForJsonAnswer(fetchOrNetworkError),
  );

/** The one element under `root` that `selector` names. A missing element
 *  throws and names the selector, so a markup change fails where it starts. */
export const requiredChild = <TElement extends Element>(
  root: ParentNode,
  selector: string,
): TElement => {
  const element = root.querySelector<TElement>(selector);
  if (element === null) throw new Error(`Missing element: ${selector}`);
  return element;
};

/** The one element of the document with this id. A missing element throws
 *  and names the id. */
export const requiredById = <TElement extends Element = HTMLElement>(
  id: string,
): TElement => requiredChild<TElement>(document, `#${id}`);

/** The attribute `root` carries, or a hard stop naming it. A missing
 * attribute is a broken page, not an empty string. */
export const requiredAttribute = (root: Element, name: string): string => {
  const value = root.getAttribute(name);
  if (value === null) {
    throw new Error(`Missing attribute: ${name}`);
  }
  return value;
};

/** Copy a complete template subtree into the current document. */
export const cloneContent = <T extends Node>(node: T): T =>
  document.importNode(node, true);

/** Mark a button busy (disabled with an aria-busy spinner) or idle again. */
export const setButtonBusy = (
  button: HTMLButtonElement,
  busy: boolean,
): void => {
  button.disabled = busy;
  if (busy) {
    button.setAttribute("aria-busy", "true");
  } else {
    button.removeAttribute("aria-busy");
  }
};

/** Run `setUp` for every element in the document that matches `selector`.
 *  Every widget on a page starts this way: find the marked elements, then
 *  enhance each one. */
export const forEachMatch = <TElement extends Element>(
  selector: string,
  setUp: ElementCallback<TElement>,
): void => {
  for (const element of document.querySelectorAll<TElement>(selector)) {
    setUp(element);
  }
};

/** Build an initializer that enhances every element matching `selector`. */
export const enhanceAll =
  <TElement extends Element>(
    selector: string,
    setUp: ElementCallback<TElement>,
  ) =>
  (): void =>
    forEachMatch(selector, setUp);
