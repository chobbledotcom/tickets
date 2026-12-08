import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-08_subscribed_booking_index",
  "Index only bookings with a subscription so the Subscriptions page can read them in id order.",
  { indexes: ["idx_listing_attendees_subscribed_id"] },
);
