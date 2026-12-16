/** Allow service events without linked listings. */

import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-19_unlinked_servicing_events",
  "Allow service events without linked listings. Add attendees.service_date and rebuild service_costs so listing_id accepts NULL.",
  {
    columns: { attendees: ["service_date"] },
  },
  // SQLite cannot drop NOT NULL from a column in place.
  ({ recreateTable }) => recreateTable("service_costs"),
);
