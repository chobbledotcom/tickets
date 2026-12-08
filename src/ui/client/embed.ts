// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Embed loader: creates an iframe and wires iframe-resizer. */

import { requiredAttribute } from "#src/ui/client/dom.ts";
import "#src/ui/client/window-globals.ts";

export const initEmbed = (script: HTMLScriptElement): void => {
  const listings = requiredAttribute(script, "data-listings").split(/[+,]/);
  const origin = new URL(script.src).origin;
  const iframeSrc = `${origin}/ticket/${listings.join("+")}?iframe=true`;
  const title = script.dataset.title ?? "Listings";

  const iframe = document.createElement("iframe");
  iframe.src = iframeSrc;
  iframe.loading = "lazy";
  iframe.style.border = "none";
  iframe.style.width = "100%";
  iframe.setAttribute("title", title);

  const parentScript = document.createElement("script");
  parentScript.src = `${origin}/iframe-resizer-parent.js`;
  parentScript.async = true;
  parentScript.fetchPriority = "high";

  let scriptLoaded = false;
  let iframeLoaded = false;

  const initResize = () => {
    if (!scriptLoaded || !iframeLoaded) return;
    window.iframeResize(
      {
        license: "GPLv3",
      },
      iframe,
    );
  };

  parentScript.onload = () => {
    scriptLoaded = true;
    initResize();
  };

  iframe.onload = () => {
    iframeLoaded = true;
    initResize();
  };

  script.after(iframe, parentScript);
};
