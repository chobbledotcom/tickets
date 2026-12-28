// effects: pure
import * as v from "valibot";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import { BOOKING_DAY_LIMITS } from "#shared/booking-timing.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import {
  NonEmptyTextSchema,
  RequiredTextSchema,
} from "#shared/validation/string.ts";

const positive = integerAtLeast(1);
const nonNegative = integerAtLeast(0);
const date = v.nullable(IsoDateSchema);
const days = v.pipe(
  integerAtLeast(BOOKING_DAY_LIMITS.min),
  v.maxValue(BOOKING_DAY_LIMITS.max),
);
const held = { listing_id: positive, quantity: positive };
const eventFields = {
  date,
  name: v.pipe(RequiredTextSchema, v.maxLength(MAX_INPUT_LENGTH)),
};
const createEvent = v.strictObject({
  ...eventFields,
  days,
  holds: v.array(v.strictObject(held)),
});
const updateEvent = v.strictObject({
  ...createEvent.entries,
  holds: v.array(v.strictObject({ ...held, quantity: nonNegative })),
  revision: NonEmptyTextSchema,
});
const summary = v.object({
  ...eventFields,
  holds: createEvent.entries.holds,
  id: positive,
});

const costFields = {
  listing_id: v.nullable(positive),
  memo: v.pipe(v.string(), v.maxLength(MAX_INPUT_LENGTH)),
};
const cost = v.object({
  ...costFields,
  amount: nonNegative,
  date: v.string(),
  id: positive,
  revision: positive,
});
const event = v.object({
  ...summary.entries,
  costs: v.array(cost),
  days,
  holds: v.array(v.object({ ...held, date, days })),
  revision: updateEvent.entries.revision,
});

export const servicingApiResources = {
  "service-costs": {
    createBodySchema: v.strictObject({
      ...costFields,
      amount: positive,
      event_id: positive,
      idempotency_key: NonEmptyTextSchema,
    }),
    feature: "servicing",
    label: "Cost",
    path: "service-costs",
    serves: { create: true, update: true },
    singleSchema: v.object({
      cost,
      kind: v.picklist(["recorded", "replayed", "saved"]),
    }),
    updateBodySchema: v.strictObject({
      amount: nonNegative,
      event_id: positive,
      revision: positive,
    }),
  },
  "service-events": {
    ...resourceTableRow("Event", "service-events", event),
    createBodySchema: createEvent,
    feature: "servicing",
    listSchema: v.object({ "service-events": v.array(summary) }),
    serves: { create: true, get: true, list: true, update: true },
    updateBodySchema: updateEvent,
  },
} as const;
