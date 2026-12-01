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
  description: optionalText,
  descriptionHTML: optionalText,
  id: v.union([v.string(), v.number()]),
  images: v.optional(v.nullable(v.array(v.string()))),
  listedOn: optionalText,
  name: optionalText,
  numberOfReviews: v.optional(v.unknown()),
  "Original Price": v.optional(v.unknown()),
  Price: v.optional(v.unknown()),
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
  const description = htmlToText(
    textOf(row.descriptionHTML) || textOf(row.description),
  );
  return {
    description,
    id,
    images: row.images ?? [],
    listedOn: textOf(row.listedOn) || null,
    price: parsePrice(row["Original Price"]) ?? parsePrice(row.Price),
    reviewCount: countOf(row.numberOfReviews),
    salePrice: parsePrice(row.Price),
    title: textOf(row.name),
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
