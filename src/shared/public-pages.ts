// effects: pure
import { START_DATE_FIELD } from "#shared/order-select.ts";

export const CATALOG_DATE_FIELD = "date";
const FEEDS = "feeds";
const NEWS = "news";

const page = <Prefix extends string, Suffix extends string>(
  prefix: Prefix,
  suffix: Suffix,
  dateField: typeof CATALOG_DATE_FIELD | typeof START_DATE_FIELD | null = null,
) => {
  const path = `/${prefix}${suffix}` as const;
  return { dateField, get: `GET ${path}` as const, path, prefix };
};

/** Only these GET routes can share a validator. Null admits no query fields. */
export const PUBLIC_PAGES = {
  category: page("category", "/:slug", CATALOG_DATE_FIELD),
  contact: page("contact", ""),
  home: page("", ""),
  listings: page("listings", "", CATALOG_DATE_FIELD),
  listingsIcs: page(FEEDS, "/listings.ics"),
  listingsRss: page(FEEDS, "/listings.rss"),
  news: page(NEWS, ""),
  newsPost: page(NEWS, "/:slug"),
  newsRss: page(FEEDS, "/news.rss"),
  order: page("order", "", START_DATE_FIELD),
  reviews: page("reviews", ""),
  sitemap: page("sitemap.xml", ""),
  sitePage: page("page", "/:slug"),
  terms: page("terms", ""),
};
