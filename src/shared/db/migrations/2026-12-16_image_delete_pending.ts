import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-16_image_delete_pending",
  "Keep an image unavailable after a request starts its deletion",
  { columns: { images: ["delete_pending"] } },
);
