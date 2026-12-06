// effects: pure
/**
 * Pure classifiers for button busy states and delayed page navigation
 * indicators.
 */

/** Delay before a slow navigation shows the top progress bar. */
export const NAV_LOADING_DELAY_MS = 250;

/** Attributes and event flags from one click on an anchor element. */
export interface LinkClickInfo {
  altKey: boolean;
  button: number;
  ctrlKey: boolean;
  download: boolean;
  href: string | null;
  locationHref: string;
  metaKey: boolean;
  shiftKey: boolean;
  target: string;
}

/** Attributes from one form submission. */
export interface FormNavInfo {
  method: string;
  target: string;
}

/** Shape of one candidate submit control inside a form. */
export interface SubmitterCandidate {
  disabled: boolean;
  tagName: string;
  type: string;
}

const DOWNLOAD_PATH_PATTERN =
  /(?:\.csv|\/csv|\/export|\/backup\/download\/.*|\/attachment\/.*|\.pkpass|\.ics)$/i;

/** True when a pathname serves a file download that never unloads the page. */
export const isDownloadPath = (pathname: string): boolean =>
  DOWNLOAD_PATH_PATTERN.test(pathname);

const isSameFrameTarget = (target: string): boolean =>
  target === "" || target.toLowerCase() === "_self";

const parseUrlOrNull = (raw: string, base: string): URL | null => {
  try {
    return new URL(raw, base);
  } catch {
    // Malformed href values from broken markup cannot navigate.
    return null;
  }
};

const isSameDocumentHash = (target: URL, current: URL): boolean =>
  target.origin === current.origin &&
  target.pathname === current.pathname &&
  target.search === current.search &&
  target.hash !== "";

/** True when a link click starts a full document navigation in the current tab. */
export const isNavigatingClick = (click: LinkClickInfo): boolean => {
  if (
    click.button !== 0 ||
    click.altKey ||
    click.ctrlKey ||
    click.metaKey ||
    click.shiftKey ||
    click.download ||
    !isSameFrameTarget(click.target) ||
    click.href === null ||
    click.href.trim() === ""
  ) {
    return false;
  }
  const target = parseUrlOrNull(click.href, click.locationHref);
  const current = parseUrlOrNull(click.locationHref, click.locationHref);
  if (target === null || current === null) return false;
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  if (isSameDocumentHash(target, current)) return false;
  return !isDownloadPath(target.pathname);
};

/** True when a GET form submit navigates the current tab. */
export const isNavigatingGetForm = (form: FormNavInfo): boolean =>
  form.method.toUpperCase() === "GET" && isSameFrameTarget(form.target);

/** True when a form control is an enabled submit button. */
export const isSubmitButton = (control: SubmitterCandidate): boolean =>
  control.tagName.toUpperCase() === "BUTTON" &&
  !control.disabled &&
  (control.type === "" || control.type.toLowerCase() === "submit");
