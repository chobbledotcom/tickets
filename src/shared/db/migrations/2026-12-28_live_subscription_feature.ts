// effects: pure
import { sql } from "#db/sql.ts";
import { LIVE_SUBSCRIPTION_STATUS_SQL } from "#shared/admin-features.ts";
import { schemaMigration } from "./define.ts";
import {
  LIVE_BOOKING_TRIGGER_NAMES,
  SUBSCRIPTION_FEATURE_IS_OFF,
} from "./schema/admin-feature-triggers.ts";

export default schemaMigration(
  "2026-12-28_live_subscription_feature",
  "Keep Subscriptions on while a booking has a live subscription.",
  { triggers: LIVE_BOOKING_TRIGGER_NAMES },
  async ({ getDb }) => {
    // The status update makes the trigger repair the feature once.
    await getDb().execute(sql`UPDATE listing_attendees
      SET subscription_status = subscription_status
      WHERE ${SUBSCRIPTION_FEATURE_IS_OFF}
        AND id = (
          SELECT booking.id FROM listing_attendees AS booking
          WHERE booking.subscription_status ${LIVE_SUBSCRIPTION_STATUS_SQL}
          LIMIT 1
        )`);
  },
);
