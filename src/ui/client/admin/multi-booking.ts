// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { buildEmbedSnippets } from "#shared/embed.ts";
import { stateCell } from "#shared/fp-cells.ts";
import {
  requiredAttribute,
  requiredChild,
  setValue,
} from "#src/ui/client/dom.ts";

/** Multi-booking link builder: track checkbox selection order and
 * render a combined URL + embed snippets once 2+ listings are selected. */
export const initMultiBookingBuilder = (): void => {
  const multiUrl = document.querySelector<HTMLInputElement>(
    "[data-multi-booking-url]",
  );
  if (!multiUrl) return;

  const multiEmbedScript = requiredChild<HTMLInputElement>(
    document,
    "[data-multi-booking-embed-script]",
  );
  const multiEmbedIframe = requiredChild<HTMLInputElement>(
    document,
    "[data-multi-booking-embed-iframe]",
  );
  const selectedSlugs = stateCell<string[]>([]);
  const domain = requiredAttribute(multiUrl, "data-domain");
  const urlPlaceholder = multiUrl.placeholder;
  const embedScriptPlaceholder = multiEmbedScript.placeholder;
  const embedIframePlaceholder = multiEmbedIframe.placeholder;

  for (const cb of document.querySelectorAll<HTMLInputElement>(
    "[data-multi-booking-slug]",
  )) {
    cb.addEventListener("change", () => {
      const slug = requiredAttribute(cb, "data-multi-booking-slug");
      const slugs = selectedSlugs.update((current) =>
        cb.checked
          ? [...current, slug]
          : current.filter((item) => item !== slug),
      );
      if (slugs.length >= 2) {
        const url = `https://${domain}/ticket/${slugs.join("+")}`;
        setValue(multiUrl, url);
        multiUrl.placeholder = "";
        const { script, iframe } = buildEmbedSnippets(url);
        setValue(multiEmbedScript, script);
        setValue(multiEmbedIframe, iframe);
        multiEmbedScript.placeholder = "";
        multiEmbedIframe.placeholder = "";
      } else {
        setValue(multiUrl, "");
        multiUrl.placeholder = urlPlaceholder;
        setValue(multiEmbedScript, "");
        setValue(multiEmbedIframe, "");
        multiEmbedScript.placeholder = embedScriptPlaceholder;
        multiEmbedIframe.placeholder = embedIframePlaceholder;
      }
    });
  }
};
