// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Auto-refresh the admin QR result panel every minute so stale links are
 *  obvious to anyone watching the screen. Fades the old QR out (500ms), swaps
 *  in the new SVG + URL, then fades the new one in (500ms). */

import * as v from "valibot";
import { parseOrNull } from "#shared/validation/parse.ts";
import { setValue } from "#src/ui/client/dom.ts";
import { formSearchParams } from "./form-params.ts";

const REFRESH_INTERVAL_MS = 60_000;
const FADE_MS = 500;
const QR_FIELDS = ["customerName", "value", "quantity", "date"];

const RefreshResponseOkSchema = v.object({
  ok: v.literal(true),
  svg: v.string(),
  url: v.string(),
});
type RefreshResponseOk = v.InferOutput<typeof RefreshResponseOkSchema>;

/** Build the refresh URL from the admin form's current values */
const buildRefreshUrl = (endpoint: string, form: HTMLFormElement): string =>
  `${endpoint}?${formSearchParams(
    form,
    (key, value) => QR_FIELDS.includes(key) && value !== "",
  ).toString()}`;

/** Fade out → swap → fade in. Animates via inline opacity so the page
 *  only needs a single `transition: opacity` CSS rule. */
const swap = (
  panel: HTMLElement,
  svgContainer: HTMLElement,
  linkInput: HTMLInputElement,
  data: RefreshResponseOk,
): Promise<void> => {
  panel.style.opacity = "0";
  return new Promise((resolve) => {
    setTimeout(() => {
      svgContainer.innerHTML = data.svg;
      setValue(linkInput, data.url);
      panel.style.opacity = "1";
      resolve();
    }, FADE_MS);
  });
};

/** Fetch a new token and swap the panel contents */
const refresh = async (
  endpoint: string,
  form: HTMLFormElement,
  panel: HTMLElement,
  svgContainer: HTMLElement,
  linkInput: HTMLInputElement,
): Promise<void> => {
  const response = await fetch(buildRefreshUrl(endpoint, form), {
    credentials: "same-origin",
  });
  if (!response.ok) return;
  const data = parseOrNull(RefreshResponseOkSchema, await response.json());
  if (data !== null) await swap(panel, svgContainer, linkInput, data);
};

/** Boot the refresher when the result panel is present on the page */
export const initQrRefresh = (): void => {
  const panel = document.querySelector<HTMLElement>("[data-qr-refresh]");
  if (!panel) return;
  const endpoint = panel.dataset.qrRefresh;
  if (!endpoint) return;
  const form = document.querySelector<HTMLFormElement>(
    `form[action="${panel.dataset.qrRefreshForm}"]`,
  );
  const svgContainer = panel.querySelector<HTMLElement>("[data-qr-svg]");
  const linkInput = panel.querySelector<HTMLInputElement>("[data-qr-link]");
  if (!form || !svgContainer || !linkInput) return;
  setInterval(
    () => refresh(endpoint, form, panel, svgContainer, linkInput),
    REFRESH_INTERVAL_MS,
  );
};
