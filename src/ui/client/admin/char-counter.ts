// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createElement, enhanceAll } from "#src/ui/client/dom.ts";

/** Remaining chars counter for textareas with maxlength. */
export const initCharCounters = enhanceAll<HTMLTextAreaElement>(
  "textarea[maxlength]",
  (ta) => {
    const max = Number(ta.getAttribute("maxlength"));
    if (!max) return;
    const counter = createElement("small", { className: "char-counter" });
    const update = () => {
      const remaining = max - ta.value.length;
      counter.textContent = `${remaining} / ${max}`;
      counter.classList.toggle("char-counter-warn", remaining < max * 0.1);
    };
    update();
    ta.addEventListener("input", update);
    ta.after(counter);
  },
);
