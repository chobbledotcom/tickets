import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-29_built_site_buyer_index",
  "Add idx_built_sites_buyer over the assigned attendee and listing of each built site. An attendee list then finds the sites of its plan buyers without a read of every site.",
  {
    indexes: ["idx_built_sites_buyer"],
  },
);
