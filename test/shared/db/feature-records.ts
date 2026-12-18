import { sql } from "#db/sql.ts";

/** One insert per table that can put Warehouse, Categories or Invoices in use. */
export const SAVED_FEATURE_RECORDS = [
  {
    feature: "categories",
    insert: sql`INSERT INTO categories (slug, slug_index, name) VALUES ('trips', 'trips-index', 'Trips')`,
    table: "categories",
  },
  {
    feature: "invoices",
    insert: sql`INSERT INTO invoices (attendee_id, body, created, share_token, share_token_index) VALUES (1, 'enc:1:a', '2026-11-04T09:00:00.000Z', 'hyb:1:a', 'index-a')`,
    table: "invoices",
  },
  {
    feature: "warehouse",
    insert: sql`INSERT INTO stock_locations (kind, path, path_index, name) VALUES ('site', 'main', 'main-index', 'Main')`,
    table: "stock_locations",
  },
  {
    feature: "warehouse",
    insert: sql`INSERT INTO stock_items (location_id, sku, sku_index, name) VALUES (1, 'tent', 'tent-index', 'Tent')`,
    table: "stock_items",
  },
] as const;
