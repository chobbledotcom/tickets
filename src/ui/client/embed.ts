// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Embed loader: creates an iframe and wires iframe-resizer. */

import { recordCell } from "#shared/fp-cells.ts";
import { createElement, requiredAttribute } from "#src/ui/client/dom.ts";
import "#src/ui/client/window-globals.ts";

export const initEmbed = (script: HTMLScriptElement): void => {
  const listings = requiredAttribute(script, "data-listings").split(/[+,]/);
  const origin = new URL(script.src).origin;
  const iframeSrc = `${origin}/ticket/${listings.join("+")}?iframe=true`;
  const title = script.dataset.title ?? "Listings";

  const iframe = createElement("iframe", {
    loading: "lazy",
    src: iframeSrc,
  });
  iframe.style.border = "none";
  iframe.style.width = "100%";
  iframe.setAttribute("title", title);

  const parentScript = document.createElement("script");
  parentScript.src = `${origin}/iframe-resizer-parent.js`;
  parentScript.async = true;
  parentScript.fetchPriority = "high";

  const loaded = recordCell({ iframe: false, script: false });

  const initResize = () => {
    const { iframe: iframeReady, script: scriptReady } = loaded.get();
    if (!scriptReady || !iframeReady) return;
    window.iframeResize(
      {
        license: "GPLv3",
      },
      iframe,
    );
  };

  parentScript.onload = () => {
    loaded.patch({ script: true });
    initResize();
  };

  iframe.onload = () => {
    loaded.patch({ iframe: true });
    initResize();
  };

  script.after(iframe, parentScript);
};
