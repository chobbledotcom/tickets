import type { MachineMoves } from "#shared/schema-atlas/machine-spec.ts";
import type { TAX_EVENTS, TAX_NODES } from "#shared/tax/machine-spec.ts";

/** Both states refuse stale writes. A refund also locks the charges. */
/* jscpd:ignore-start -- static data, not code */
export const EXPECTED_MOVES: MachineMoves<
  (typeof TAX_NODES)[number]["id"],
  (typeof TAX_EVENTS)[number]["id"]
> = {
  active: {
    charge: "active",
    charge_add: "active",
    refund: "refunded",
    save: "active",
    setting_add: "active",
    setting_add_fraction: "active",
    setting_add_zero: "active",
    setting_included: "active",
    setting_included_fraction: "active",
    setting_included_zero: "active",
    setting_none: "active",
  },
  refunded: {
    refund: "refunded",
    save: "refunded",
    setting_add: "refunded",
    setting_add_fraction: "refunded",
    setting_add_zero: "refunded",
    setting_included: "refunded",
    setting_included_fraction: "refunded",
    setting_included_zero: "refunded",
    setting_none: "refunded",
  },
};
/* jscpd:ignore-end */
