// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import * as v from "valibot";
import { type StateCell, stateCell } from "#shared/fp-cells.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { requiredAttribute, setValue } from "#src/ui/client/dom.ts";
import { createAbortSlot, createTimerSlot } from "#src/ui/client/lifecycle.ts";
import { formSearchParams } from "./form-params.ts";

/** Live availability for the public order gallery.
 *
 * Without JS the gallery is a plain GET form (CSS-only cart) and availability
 * is settled on the booking page. This enhancement keeps cards honest as the
 * visitor builds their order. On every change it queries
 * `GET /order/availability` with the cart form's wire format. It greys out
 * items that no longer fit and shows "Remove <name> to add" when an earlier
 * choice holds capacity. It nudges for a date when a chosen item needs one.
 * The hidden `order` field tracks add order so messages honour the earliest
 * choice.
 */

const REFRESH_DELAY_MS = 200;

/* jscpd:ignore-start -- static data, not code */
const CardStateSchema = v.object({
  label: v.string(),
  state: v.string(),
});

const AvailabilityBodySchema = v.object({
  dateNeeded: v.optional(v.boolean()),
  states: v.optional(v.record(v.string(), CardStateSchema)),
});
/* jscpd:ignore-end */

type CardState = v.InferOutput<typeof CardStateSchema>;
type AvailabilityBody = v.InferOutput<typeof AvailabilityBodySchema>;

/** Ask the availability endpoint how each card stands beside the current
 * form state, or null on a non-OK answer. */
const fetchStates = async (
  form: HTMLFormElement,
  signal: AbortSignal,
): Promise<AvailabilityBody | null> => {
  const response = await fetch(
    `/order/availability?${formSearchParams(form)}`,
    { signal },
  );
  return response.ok
    ? parseOrNull(AvailabilityBodySchema, await response.json())
    : null;
};

const trackAddedOrder = (
  added: StateCell<string[]>,
  target: EventTarget | null,
): string | null => {
  if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") {
    return null;
  }
  const key = target.closest<HTMLElement>("[data-order-key]")?.dataset.orderKey;
  if (!key) return null;
  const next = added.update((current) =>
    target.checked
      ? current.includes(key)
        ? current
        : [...current, key]
      : current.filter((item) => item !== key),
  );
  return next.join(",");
};

export const initOrderGallery = (): void => {
  const form = document.querySelector<HTMLFormElement>(
    "form[data-order-gallery]",
  );
  if (!form) return;
  const orderField = form.querySelector<HTMLInputElement>(
    'input[name="order"]',
  );
  const dateWrap = form.querySelector<HTMLElement>("[data-order-date]");
  const cards = [...form.querySelectorAll<HTMLElement>("[data-order-key]")];
  const added = stateCell<string[]>([]);

  const applyStates = (
    states: Record<string, CardState | undefined>,
    dateNeeded: boolean,
  ): void => {
    for (const card of cards) {
      // Cards are selected BY [data-order-key], so the key always exists.
      const info = states[requiredAttribute(card, "data-order-key")];
      const box = card.querySelector<HTMLInputElement>("input.order-select");
      if (!info || !box) continue;
      const label = card.querySelector<HTMLElement>("[data-order-state-label]");
      if (label) label.textContent = info.label;
      card.dataset.orderState = info.state;
      // A card that no longer fits cannot be ticked — but a ticked card is
      // never locked, so the visitor can always change their mind.
      box.disabled =
        !box.checked &&
        (info.state === "blocked" || info.state === "unavailable");
    }
    dateWrap?.classList.toggle("order-date--needed", dateNeeded);
  };

  const timer = createTimerSlot();
  const inFlight = createAbortSlot();
  const refresh = (): void => {
    timer.schedule(async () => {
      const controller = inFlight.replace();
      try {
        const data = await fetchStates(form, controller.signal);
        if (data !== null) {
          applyStates(data.states ?? {}, data.dateNeeded === true);
        }
      } catch {
        // Aborted or offline — the booking page re-checks availability anyway.
      } finally {
        inFlight.finish(controller);
      }
    }, REFRESH_DELAY_MS);
  };

  form.addEventListener("change", (event) => {
    const orderValue = trackAddedOrder(added, event.target);
    if (orderValue !== null && orderField) setValue(orderField, orderValue);
    refresh();
  });
};
