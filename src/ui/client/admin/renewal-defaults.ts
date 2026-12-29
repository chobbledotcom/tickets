// effects: pure
/// <reference lib="dom" />
import { enhanceAll } from "#src/ui/client/dom.ts";

export const initRenewalDefaults = enhanceAll<HTMLInputElement>(
  'form.listing-form--default-hidden input[name="monthsPerUnit"]',
  (months) => {
    const update = (): void => {
      months.toggleAttribute(
        "data-zero-renewal-months",
        Number(months.value) === 0,
      );
    };
    months.addEventListener("input", update);
    update();
  },
);
