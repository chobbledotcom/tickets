// effects: pure
import { sql } from "#db/sql.ts";
import { TAX_STATE_KINDS } from "#shared/tax/transitions.ts";
import { attendeeIdColumn } from "./columns.ts";
import { checked, oneOf, text, wholeNumber } from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";

export const taxTables = declaredTables([
  [
    "booking_tax_assessments",
    {
      columns: [
        ["booking_group", text],
        ["revision", checked(sql`revision >= 0`)(wholeNumber)],
        attendeeIdColumn,
        ["event_group", text],
        ["state", oneOf("state", TAX_STATE_KINDS)(text)],
        ["assessment", checked(sql`json_valid(assessment)`)(text)],
        ["occurred_at", text],
      ],
      indexes: [
        uniqueIndex(
          "idx_booking_tax_assessments_revision",
          "booking_group",
          "revision",
        ),
        uniqueIndex("idx_booking_tax_assessments_event", "event_group"),
        plainIndex(
          "idx_booking_tax_assessments_attendee",
          "attendee_id",
          "booking_group",
          "revision",
        ),
      ],
    },
  ],
]);
