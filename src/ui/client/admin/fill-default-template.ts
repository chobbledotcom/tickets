// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import {
  forEachMatch,
  requiredAttribute,
  setValue,
} from "#src/ui/client/dom.ts";

/** Fill default template: clicking "Edit default template" fills the textarea
 * from its data-default-tpl attribute when the textarea is empty. */
export const initFillDefaultTemplate = (): void =>
  forEachMatch<HTMLAnchorElement>("[data-fill-default]", (link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const ta = document.getElementById(
        requiredAttribute(link, "data-fill-default"),
      ) as HTMLTextAreaElement | null;
      if (ta && !ta.value) {
        setValue(ta, ta.dataset.defaultTpl ?? "");
        ta.focus();
      }
    });
  });
