import { INSTALL_CONTENT_REVISION } from "#db/revision-sql.ts";
import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-12-19_content_revision",
  "Give public pages a database revision.",
  async ({ getDb }) => {
    await getDb().execute(INSTALL_CONTENT_REVISION);
  },
);
