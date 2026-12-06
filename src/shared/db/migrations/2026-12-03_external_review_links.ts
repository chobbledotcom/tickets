import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-03_external_review_links",
  "Allow external sources to link to reviews.",
  async ({ recreateTable }) => {
    await recreateTable("external_source_links");
  },
);
