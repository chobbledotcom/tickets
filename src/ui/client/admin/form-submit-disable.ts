// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Lock POST form controls on submit and mark the active submit button busy.
 * Show a delayed top bar during slow navigations, and clear both states on
 * bfcache return.
 *
 * Uses requestAnimationFrame so the browser sends the form before controls
 * disable. Listeners that call preventDefault skip busy feedback.
 */
import {
  isNavigatingClick,
  isNavigatingGetForm,
  isSubmitButton,
  NAV_LOADING_DELAY_MS,
} from "./loading-rules.ts";

const NAV_LOADING_ATTR = "data-nav-loading";
const SUBMITTING_ATTR = "data-submitting";

const whenNotPrevented = (event: Event, run: () => void): void => {
  requestAnimationFrame(() => {
    if (!event.defaultPrevented) run();
  });
};

const isPostForm = (target: EventTarget | null): target is HTMLFormElement =>
  target instanceof window.HTMLFormElement &&
  target.matches('form[method="POST" i]');

const submitButtonFor = (
  form: HTMLFormElement,
  event: Event,
): HTMLButtonElement | null => {
  const submitter = (event as SubmitEvent).submitter;
  if (submitter instanceof window.HTMLButtonElement) return submitter;
  for (const element of Array.from(form.elements)) {
    if (
      element instanceof window.HTMLButtonElement &&
      isSubmitButton({
        disabled: element.disabled,
        tagName: element.tagName,
        type: element.getAttribute("type") ?? "",
      })
    ) {
      return element;
    }
  }
  return null;
};

/** Lock POST form controls on native submit and mark the submitter busy. */
export const initFormSubmitDisable = (): void => {
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!isPostForm(form)) return;
    if (form.hasAttribute(SUBMITTING_ATTR)) {
      event.preventDefault();
      return;
    }
    form.setAttribute(SUBMITTING_ATTR, "true");
    requestAnimationFrame(() => {
      if (event.defaultPrevented) {
        form.removeAttribute(SUBMITTING_ATTR);
        return;
      }
      const submitter = submitButtonFor(form, event);
      form.setAttribute("aria-busy", "true");
      submitter?.setAttribute("aria-busy", "true");
      for (const element of Array.from(form.elements)) {
        (element as HTMLInputElement | HTMLButtonElement).disabled = true;
      }
    });
  });

  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    for (const form of document.querySelectorAll('form[method="POST" i]')) {
      form.removeAttribute(SUBMITTING_ATTR);
      form.removeAttribute("aria-busy");
      for (const busy of form.querySelectorAll('[aria-busy="true"]')) {
        busy.removeAttribute("aria-busy");
      }
    }
    for (const el of document.querySelectorAll<
      HTMLInputElement | HTMLButtonElement
    >('form[method="POST" i] :disabled')) {
      el.disabled = false;
    }
  });
};

const isAnchorNavigation = (event: MouseEvent): boolean => {
  const anchor =
    event.target instanceof window.Element ? event.target.closest("a") : null;
  if (anchor === null) return false;
  return isNavigatingClick({
    altKey: event.altKey,
    button: event.button,
    ctrlKey: event.ctrlKey,
    download: anchor.hasAttribute("download"),
    href: anchor.getAttribute("href"),
    locationHref: window.location.href,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    target: anchor.getAttribute("target") ?? "",
  });
};

const isGetFormNavigation = (event: Event): boolean => {
  const form = event.target;
  if (!(form instanceof window.HTMLFormElement)) return false;
  return isNavigatingGetForm({
    method: form.getAttribute("method") ?? "GET",
    target: form.getAttribute("target") ?? "",
  });
};

const watchNavigation = <K extends "click" | "submit">(
  type: K,
  matches: (event: DocumentEventMap[K]) => boolean,
  arm: () => void,
): void => {
  document.addEventListener(type, (event) => {
    if (matches(event)) whenNotPrevented(event, arm);
  });
};

/** Show a top progress bar when a page navigation takes longer than 250ms. */
export const initNavigationLoading = (): void => {
  // single-assignment-ignore: tracks the single active navigation delay timer
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    document.documentElement.removeAttribute(NAV_LOADING_ATTR);
  };

  const arm = (): void => {
    clear();
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      document.documentElement.setAttribute(NAV_LOADING_ATTR, "true");
    }, NAV_LOADING_DELAY_MS);
  };

  watchNavigation("click", isAnchorNavigation, arm);
  watchNavigation("submit", isGetFormNavigation, arm);
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", clear);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") clear();
  });
};
