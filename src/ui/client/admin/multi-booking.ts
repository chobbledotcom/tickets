// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { buildEmbedSnippets } from "#shared/embed/index.ts";
import { stateCell } from "#shared/fp/cells.ts";
import {
  forEachMatch,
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

  const bindField = (input: HTMLInputElement) => {
    const placeholder = input.placeholder;
    return (value: string): void => {
      setValue(input, value);
      input.placeholder = value === "" ? placeholder : "";
    };
  };

  const setUrl = bindField(multiUrl);
  const setScript = bindField(
    requiredChild<HTMLInputElement>(
      document,
      "[data-multi-booking-embed-script]",
    ),
  );
  const setIframe = bindField(
    requiredChild<HTMLInputElement>(
      document,
      "[data-multi-booking-embed-iframe]",
    ),
  );
  const selectedSlugs = stateCell<string[]>([]);
  const domain = requiredAttribute(multiUrl, "data-domain");

  forEachMatch<HTMLInputElement>("[data-multi-booking-slug]", (cb) => {
    cb.addEventListener("change", () => {
      const slug = requiredAttribute(cb, "data-multi-booking-slug");
      const slugs = selectedSlugs.update((current) =>
        cb.checked
          ? [...current, slug]
          : current.filter((item) => item !== slug),
      );
      if (slugs.length >= 2) {
        const url = `https://${domain}/ticket/${slugs.join("+")}`;
        const { script, iframe } = buildEmbedSnippets(url);
        setUrl(url);
        setScript(script);
        setIframe(iframe);
      } else {
        setUrl("");
        setScript("");
        setIframe("");
      }
    });
  });
};
