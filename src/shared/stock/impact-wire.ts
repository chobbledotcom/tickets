// effects: pure
import * as v from "valibot";
import { PositiveWholeNumber } from "#shared/stock/primitives.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

export const IMPACT_CODE = "impact_confirmation_required";

/** An incorrect token needs a new preview, not a format error. */
export const stockLinkBody = <Entries extends v.ObjectEntries>(
  entries: Entries,
) =>
  v.object({
    ...entries,
    confirm_impact: v.optional(v.string("confirm_impact must be text")),
  });

const change = v.object({
  after_assigned: integerAtLeast(0),
  after_required: integerAtLeast(0),
  before_assigned: integerAtLeast(0),
  before_required: integerAtLeast(0),
  resource_id: PositiveWholeNumber,
  resource_kind: v.picklist(["item", "pool"]),
  resource_name: v.string(),
});

const order = v.object({
  attendee_id: PositiveWholeNumber,
  changes: v.array(change),
  listing_attendee_id: PositiveWholeNumber,
  listing_id: PositiveWholeNumber,
  listing_name: v.string(),
  quantity: PositiveWholeNumber,
});

export const ImpactConflictSchema = v.object({
  affected_orders: v.array(order),
  code: v.literal(IMPACT_CODE),
  confirm_impact: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  error: v.string(),
});

export const wireImpactConflict = serializeWire(ImpactConflictSchema);
