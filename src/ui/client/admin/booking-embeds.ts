// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Auto-resize embedded booking iframes rendered by `[booking:<slug>]`
 * shortcodes on public site pages (and in the admin markdown preview).
 *
 * Loads `iframe-resizer-parent.js` lazily on first embed so pages without
 * embedded bookings pay no extra script download.
 */

import { IFRAME_RESIZER_PARENT_JS_PATH } from "#shared/asset-paths.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
import { createElement } from "#src/ui/client/dom.ts";
import "#src/ui/client/window-globals.ts";
import { bundleUrl } from "./bundle-loader.ts";

const BOUND_ATTR = "data-booking-embed-bound";

const loaderCell = stateCell<{
  doc: Document;
  promise: Promise<void>;
} | null>(null);

const loadIframeResizerParent = (doc: Document): Promise<void> => {
  if (typeof window.iframeResize === "function") return Promise.resolve();
  const existing = loaderCell.get();
  if (existing !== null && existing.doc === doc) return existing.promise;
  const script = createElement("script", {
    async: true,
    src: bundleUrl(IFRAME_RESIZER_PARENT_JS_PATH),
  });
  const pending = new Promise<void>((resolve, reject) => {
    doc.head.appendChild(script);
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        if (loaderCell.get()?.promise === pending) loaderCell.write(null);
        reject(new Error("iframe-resizer-parent failed to load"));
      },
      { once: true },
    );
  });
  loaderCell.write({ doc, promise: pending });
  return pending;
};

const resizeWhenReady = async (
  doc: Document,
  iframes: readonly HTMLIFrameElement[],
): Promise<void> => {
  try {
    await loadIframeResizerParent(doc);
    for (const iframe of iframes) {
      if (iframe.isConnected) {
        window.iframeResize({ license: "GPLv3" }, iframe);
      }
    }
  } catch {
    // The iframe stays usable at its CSS fallback height.
  }
};

/** Apply declared aspect ratios to media embed wrappers without inline style
 * attributes. Strict CSP stays satisfied for custom x/y ratios. */
const applyMediaAspectRatios = (root: ParentNode): void => {
  const wrappers = root.querySelectorAll<HTMLElement>(
    "[data-media-embed][data-aspect-ratio]",
  );
  for (const wrapper of wrappers) {
    const ratio = wrapper.getAttribute("data-aspect-ratio");
    if (ratio) wrapper.style.aspectRatio = ratio.replace("/", " / ");
  }
};

/** Bind iframe-resizer to every booking embed iframe and apply media embed
 * aspect ratios inside `root`. */
export const attachBookingEmbeds = (root: ParentNode = document): void => {
  applyMediaAspectRatios(root);
  const iframes = [
    ...root.querySelectorAll<HTMLIFrameElement>("iframe[data-booking-embed]"),
  ].filter((iframe) => !iframe.hasAttribute(BOUND_ATTR));
  if (iframes.length === 0) return;
  for (const iframe of iframes) iframe.setAttribute(BOUND_ATTR, "true");
  const doc = requireValue(
    iframes[0],
    "Booking embeds list unexpectedly empty",
  ).ownerDocument;
  void resizeWhenReady(doc, iframes);
};

export const initBookingEmbeds = (): void => attachBookingEmbeds(document);
