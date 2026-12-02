/** The saved Etsy listing snapshot and the Apify rows it comes from.
 *
 *  Apify is an external boundary. Every actor row is read through a valibot
 *  schema, and the saved snapshot is read through another. The rest of the
 *  importer reads only the normalised row below.
 */

import * as v from "valibot";

/** The snapshot format version. A file at another version is refused. */
export const SNAPSHOT_VERSION = 1;

export type EtsyPrice = {
  readonly amount: number;
  readonly currency: string | null;
};

export type EtsySnapshotRow = {
  readonly description: string;
  readonly id: string;
  readonly images: readonly string[];
  readonly listedOn: string | null;
  readonly price: EtsyPrice | null;
  readonly reviewCount: number | null;
  readonly salePrice: EtsyPrice | null;
  readonly title: string;
  readonly url: string | null;
};

const AmountSchema = v.custom<number>(
  (value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
  "price must be a non-negative finite number",
);

const PriceSchema = v.object({
  amount: AmountSchema,
  currency: v.nullable(v.string()),
});

const SnapshotRowSchema = v.strictObject({
  description: v.string(),
  id: v.pipe(v.string(), v.nonEmpty()),
  images: v.array(v.string()),
  listedOn: v.nullable(v.string()),
  price: v.nullable(PriceSchema),
  reviewCount: v.nullable(v.number()),
  salePrice: v.nullable(PriceSchema),
  title: v.string(),
  url: v.nullable(v.string()),
});

const SnapshotFileSchema = v.strictObject({
  rows: v.array(SnapshotRowSchema),
  version: v.literal(SNAPSHOT_VERSION),
});

/** An actor field that may be missing, null, or text. */
const optionalText = v.optional(v.nullable(v.string()));

/** The fields the Etsy actor answers with that this tool reads. Other fields
 *  stay in the raw row and are ignored. */
const ActorRowSchema = v.looseObject({
  currency: optionalText,
  descriptionHTML: optionalText,
  descriptionHtml: optionalText,
  descriptionMarkdown: optionalText,
  descriptionText: optionalText,
  id: v.union([v.string(), v.number()]),
  images: v.optional(v.nullable(v.array(v.string()))),
  lastListedDate: optionalText,
  originalPrice: v.optional(v.unknown()),
  price: v.optional(v.unknown()),
  reviewCount: v.optional(v.unknown()),
  title: optionalText,
  url: optionalText,
});

/** Text from a field that may be missing or null. */
const textOf = (value: string | null | undefined): string =>
  value?.trim() ?? "";

/** Decode the entities the Etsy descriptions use. */
const decode = (text: string): string =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");

/** Turn the Etsy description HTML into the plain text the listing stores. */
export const htmlToText = (html: string): string =>
  decode(
    html
      .replace(/<br\s*\/?>/gi, "\n\n")
      .replace(/<\/(p|div|li|h\d)>/gi, "\n\n")
      .replace(/<li[^>]*>/gi, "\u2022 ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** A description with each line break kept as a paragraph break. Etsy
 *  descriptions are plain text, so a single line break is the seller's
 *  formatting and Markdown would otherwise collapse it into a space. */
const paragraphs = (text: string): string =>
  text.replace(/\r\n?/g, "\n").trim().replace(/\n+/g, "\n\n");

/** The one description the listing stores. The actor's Markdown keeps the
 *  seller's paragraph breaks; the text fields are the fallback. */
const descriptionOf = (row: v.InferOutput<typeof ActorRowSchema>): string => {
  const markdown = textOf(row.descriptionMarkdown);
  if (markdown !== "") return paragraphs(markdown);
  const html = textOf(row.descriptionHtml) || textOf(row.descriptionHTML);
  if (html !== "") return htmlToText(html);
  return paragraphs(textOf(row.descriptionText));
};

/** A three-letter currency code, or null when the actor gives none. */
const currencyOf = (value: string | null | undefined): string | null => {
  const code = textOf(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
};

/** An actor price with the actor's currency when the amount has no currency
 *  of its own. */
const priceOf = (value: unknown, currency: string | null): EtsyPrice | null => {
  const price = parsePrice(value);
  return price === null
    ? null
    : { ...price, currency: price.currency ?? currency };
};

/** The currency symbol table. Longer entries come first so "C$" is not read
 *  as a bare dollar. */
/* jscpd:ignore-start -- static data, not code */
const CURRENCY_SYMBOLS: readonly (readonly [string, string])[] = [
  ["C$", "CAD"],
  ["A$", "AUD"],
  ["R$", "BRL"],
  ["£", "GBP"],
  ["€", "EUR"],
  ["¥", "JPY"],
  ["₹", "INR"],
  ["₩", "KRW"],
  ["$", "USD"],
];
/* jscpd:ignore-end */

/** The currency named by a price text, when it names one. */
export const currencyFromText = (text: string): string | null => {
  const code = /\b([A-Z]{3})\b/.exec(text)?.[1];
  if (code !== undefined) return code;
  for (const [symbol, currency] of CURRENCY_SYMBOLS) {
    if (text.includes(symbol)) return currency;
  }
  return null;
};

/** A price as the actor writes it: a number, or text such as "Now£61.65". A
 *  missing or unreadable price has no amount. */
export const parsePrice = (value: unknown): EtsyPrice | null => {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0
      ? { amount: value, currency: null }
      : null;
  }
  if (typeof value !== "string") return null;
  const amountText = /\d[\d,]*(?:\.\d+)?/.exec(value)?.[0];
  if (amountText === undefined) return null;
  const amount = Number(amountText.replace(/,/g, ""));
  if (!Number.isFinite(amount)) return null;
  return { amount, currency: currencyFromText(value) };
};

/** The count the actor gave, or null when it gave none. */
const countOf = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return value < 0 ? null : value;
};

/** The listing id the actor gave, or a refusal. */
const idOf = (
  row: v.InferOutput<typeof ActorRowSchema>,
  index: number,
): string => {
  const id = typeof row.id === "number" ? String(row.id) : row.id.trim();
  if (!/^\d+$/.test(id)) {
    throw new Error(`Apify row ${index + 1} has no whole listing id.`);
  }
  return id;
};

/** The normalised row for one actor row. */
const rowOf = (raw: unknown, index: number): EtsySnapshotRow => {
  const parsed = v.safeParse(ActorRowSchema, raw);
  if (!parsed.success) {
    throw new Error(
      `Apify row ${index + 1} is invalid: ${parsed.issues
        .map((issue) => issue.message)
        .join("; ")}`,
    );
  }
  const row = parsed.output;
  const id = idOf(row, index);
  const currency = currencyOf(row.currency);
  return {
    description: descriptionOf(row),
    id,
    images: row.images ?? [],
    listedOn: textOf(row.lastListedDate) || null,
    price: priceOf(row.originalPrice, currency) ?? priceOf(row.price, currency),
    reviewCount: countOf(row.reviewCount),
    salePrice: priceOf(row.price, currency),
    title: textOf(row.title),
    url: textOf(row.url) || null,
  };
};

/** Turn the actor's dataset rows into the snapshot rows, one per Etsy id. A
 *  row that appears twice keeps the last copy, which is the newest page. */
export const normalizeActorRows = (raw: unknown): EtsySnapshotRow[] => {
  const parsed = v.safeParse(v.array(v.unknown()), raw);
  if (!parsed.success) {
    throw new Error("The Apify actor did not return a list of items.");
  }
  const byId = new Map<string, EtsySnapshotRow>();
  parsed.output.forEach((row, index) => {
    const normalised = rowOf(row, index);
    byId.set(normalised.id, normalised); // single-assignment-ignore: The snapshot keeps the last row for each id.
  });
  return [...byId.values()];
};

/** Read a snapshot file's text. A malformed file or a duplicate Etsy id stops
 *  the import before any site write. */
export const parseSnapshotText = (text: string): EtsySnapshotRow[] => {
  let raw: unknown; // single-assignment-ignore: The parser reads the file body once.
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error("The snapshot is not valid JSON.");
  }
  const parsed = v.safeParse(SnapshotFileSchema, raw);
  if (!parsed.success) {
    throw new Error(`The snapshot is invalid: ${v.summarize(parsed.issues)}`);
  }
  const ids = new Set<string>();
  for (const row of parsed.output.rows) {
    if (ids.has(row.id)) {
      throw new Error(
        `The snapshot names Etsy listing ${row.id} more than once.`,
      );
    }
    ids.add(row.id); // single-assignment-ignore: The id set records each Etsy listing once.
  }
  return parsed.output.rows;
};

/** The text written for a snapshot. */
export const snapshotText = (rows: readonly EtsySnapshotRow[]): string =>
  `${JSON.stringify({ rows, version: SNAPSHOT_VERSION }, null, 2)}\n`;
