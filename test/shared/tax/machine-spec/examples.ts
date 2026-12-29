import { TAX_EVENTS } from "#shared/tax/machine-spec.ts";
import type { TaxBasis, TaxPolicy } from "#shared/tax/types.ts";

type EventId = (typeof TAX_EVENTS)[number]["id"];

export const taxEvent = (id: EventId) => {
  const event = TAX_EVENTS.find((candidate) => candidate.id === id);
  if (!event) throw new Error(`No tax event has id ${id}.`);
  return event;
};

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS = {
  setting_add: { mode: "add_to_total", rateBasisPoints: 2000 },
  setting_add_fraction: { mode: "add_to_total", rateBasisPoints: 1751 },
  setting_add_zero: { mode: "add_to_total", rateBasisPoints: 0 },
  setting_included: { mode: "calculate_from_total", rateBasisPoints: 2000 },
  setting_included_fraction: {
    mode: "calculate_from_total",
    rateBasisPoints: 1751,
  },
  setting_included_zero: { mode: "calculate_from_total", rateBasisPoints: 0 },
  setting_none: { mode: "none" },
} satisfies Record<Extract<EventId, `setting_${string}`>, TaxPolicy>;
/* jscpd:ignore-end */

const singleTicket = (gross: number, charge = 0): TaxBasis => ({
  charges: [{ gross: charge }],
  lines: [{ gross, listingId: 1 }],
  modifiers: [],
});

export const bases = {
  charge: singleTicket(1000, 333),
  discount: {
    charges: [{ gross: 0 }],
    lines: [
      { gross: 1001, listingId: 1 },
      { gross: 499, listingId: 2 },
    ],
    modifiers: [
      { delta: -137, modifierId: 1 },
      { delta: 63, modifierId: 2 },
    ],
  },
  half: singleTicket(3),
  ties: {
    charges: [{ gross: 0 }],
    lines: [
      { gross: 1, listingId: 1 },
      { gross: 1, listingId: 2 },
    ],
    modifiers: [{ delta: 1, modifierId: 1 }],
  },
  zero: singleTicket(0),
} satisfies Record<string, TaxBasis>;
