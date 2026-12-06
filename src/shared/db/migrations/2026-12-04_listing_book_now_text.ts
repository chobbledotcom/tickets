import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-12-04_listing_book_now_text",
  "Add the listings.book_now_text column: the optional words on a listing's public booking button. Every existing listing starts blank, so it shows the site's standard words.",
  {
    columns: { listings: ["book_now_text"] },
  },
);
