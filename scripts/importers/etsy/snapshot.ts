/** The saved Etsy listing snapshot and the Apify rows it comes from.
 *
 *  Apify is an external boundary. Every actor row is read through a valibot
 *  schema, and the saved snapshot is read through another. The rest of the
 *  importer reads only the normalised row below.
 */

import * as v from "valibot";
import { ensureUnique } from "#scripts/importers/etsy/unique.ts";
import { parseJsonWith } from "#shared/read-json.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { parseOrThrow, parserFor } from "#shared/validation/parse.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";

/** The snapshot format version. A file at another version is refused. */
export const SNAPSHOT_VERSION = 3;

export type EtsyPrice = {
  readonly amount: number;
  readonly currency: string | null;
};

export type EtsySnapshotRow = {
  readonly categoryPath: readonly string[];
  readonly description: string;
  readonly id: string;
  readonly images: readonly string[];
  readonly listedOn: string | null;
  readonly price: EtsyPrice | null;
  readonly reviewCount: number | null;
  readonly salePrice: EtsyPrice | null;
  readonly shopSections: readonly string[];
  readonly title: string;
  readonly url: string | null;
};

const AmountSchema = v.custom<number>(
  (value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
  "price must be a non-negative finite number",
);

const NullableString = v.nullable(v.string());
const NullableNumber = v.nullable(v.number());

const PriceSchema = v.object({
  amount: AmountSchema,
  currency: NullableString,
});

const SnapshotRowSchema = v.strictObject({
  categoryPath: v.array(v.string()),
  description: v.string(),
  id: v.pipe(v.string(), v.nonEmpty()),
  images: v.array(v.string()),
  listedOn: NullableString,
  price: v.nullable(PriceSchema),
  reviewCount: NullableNumber,
  salePrice: v.nullable(PriceSchema),
  shopSections: v.array(v.string()),
  title: v.string(),
  url: NullableString,
});

const SnapshotFileSchema = v.strictObject({
  rows: v.array(SnapshotRowSchema),
  version: v.literal(SNAPSHOT_VERSION),
});

/** The fields the Etsy actor answers with that this tool reads. Other fields
 *  stay in the raw row and are ignored. */
/* jscpd:ignore-start -- static Valibot actor schema, not code */
const ActorRowSchema = v.looseObject({
  category: OptionalNullableStringSchema,
  categoryPath: v.optional(
    v.nullable(v.union([v.string(), v.array(v.string())])),
  ),
  currency: OptionalNullableStringSchema,
  description: OptionalNullableStringSchema,
  id: v.union([v.string(), v.number()]),
  images: v.optional(v.nullable(v.array(v.string()))),
  listingReviewCount: v.optional(v.unknown()),
  price: v.optional(v.unknown()),
  renewedAt: OptionalNullableStringSchema,
  salePrice: v.optional(v.unknown()),
  sectionName: OptionalNullableStringSchema,
  shopCurrency: OptionalNullableStringSchema,
  shopPrice: v.optional(v.unknown()),
  title: OptionalNullableStringSchema,
  url: OptionalNullableStringSchema,
});
/* jscpd:ignore-end */

const itemsSchema = v.array(v.unknown());

/** Text from a field that may be missing or null. */
const textOf = (value: string | null | undefined): string =>
  value?.trim() ?? "";

/** A description with each line break kept as a paragraph break. Etsy
 *  descriptions are plain text, so a single line break is the seller's
 *  formatting and Markdown would otherwise collapse it into a space. */
const paragraphs = (text: string): string =>
  text.replace(/\r\n?/g, "\n").trim().replace(/\n+/g, "\n\n");

/** The one description the listing stores. The shop actor answers with plain
 *  text that keeps the seller's paragraph breaks. */
const descriptionOf = (row: v.InferOutput<typeof ActorRowSchema>): string =>
  paragraphs(textOf(row.description));

/** A category slug as a person reads it: "spa_and_relaxation" becomes
 *  "Spa & Relaxation". */
const titleOfSlug = (slug: string): string =>
  slug
    .replace(/_and_/g, " & ")
    .replace(/_/g, " ")
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** The category segments the actor named, from the top level to the leaf. The
 *  shop actor names the path as a dotted slug string and the leaf with its
 *  own words. */
const categoryPathOf = (
  row: v.InferOutput<typeof ActorRowSchema>,
): readonly string[] => {
  const cleaned = (segments: readonly string[]): string[] =>
    segments.map(textOf).filter((name) => name !== "");
  const named = row.categoryPath;
  const array = Array.isArray(named) ? cleaned(named) : [];
  if (array.length > 0) return array;
  const slugs = cleaned((typeof named === "string" ? named : "").split("."));
  if (slugs.length > 0) {
    const leaf = textOf(row.category);
    return slugs.map((slug, index) =>
      index === slugs.length - 1 && leaf !== "" ? leaf : titleOfSlug(slug),
    );
  }
  const leaf = textOf(row.category);
  return leaf === "" ? [] : cleaned(leaf.split("<"));
};

/** The shop sections the row belongs to. The shop actor names one section in
 *  each row. */
const shopSectionsOf = (
  row: v.InferOutput<typeof ActorRowSchema>,
): readonly string[] =>
  [textOf(row.sectionName)].filter((section) => section !== "");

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

const NumericPriceSchema = v.pipe(
  AmountSchema,
  v.transform((amount): EtsyPrice => ({ amount, currency: null })),
);

const TextPriceSchema = v.pipe(
  v.string(),
  v.transform((value): EtsyPrice | null => {
    const amountText = /\d[\d,]*(?:\.\d+)?/.exec(value)?.[0];
    if (amountText === undefined) return null;
    const amount = Number(amountText.replace(/,/g, ""));
    return Number.isFinite(amount)
      ? { amount, currency: currencyFromText(value) }
      : null;
  }),
  v.check((price): price is EtsyPrice => price !== null),
);

const ActorPriceSchema = v.union([NumericPriceSchema, TextPriceSchema]);

const ActorIdSchema = v.pipe(
  v.union([
    v.pipe(v.number(), v.transform(String)),
    v.pipe(v.string(), v.trim()),
  ]),
  v.regex(/^\d+$/),
);

/** A price as the actor writes it: a number, or text such as "Now£61.65". A
 *  missing or unreadable price has no amount. */
export const parsePrice: (value: unknown) => EtsyPrice | null =
  parserFor(ActorPriceSchema);

/** The count the actor gave, or null when it gave none. */
const countOf = parserFor(integerAtLeast(0));

/** The listing id the actor gave, or a refusal. */
const idOf = (
  row: v.InferOutput<typeof ActorRowSchema>,
  index: number,
): string =>
  parseOrThrow(
    ActorIdSchema,
    row.id,
    () => new Error(`Apify row ${index + 1} has no whole listing id.`),
  );

/** The normalised row for one actor row. */
const rowOf = (raw: unknown, index: number): EtsySnapshotRow => {
  const row = parseOrThrow(
    ActorRowSchema,
    raw,
    (issues) =>
      new Error(
        `Apify row ${index + 1} is invalid: ${issues
          .map((issue) => issue.message)
          .join("; ")}`,
      ),
  );
  const id = idOf(row, index);
  const currency = currencyOf(row.currency);
  const price =
    priceOf(row.shopPrice, currencyOf(row.shopCurrency)) ??
    priceOf(row.price, currency);
  const sale = priceOf(row.salePrice, currency);
  return {
    categoryPath: categoryPathOf(row),
    description: descriptionOf(row),
    id,
    images: row.images ?? [],
    listedOn: textOf(row.renewedAt) || null,
    price,
    reviewCount: countOf(row.listingReviewCount),
    salePrice:
      sale !== null && price !== null && sale.currency === price.currency
        ? sale
        : null,
    shopSections: shopSectionsOf(row),
    title: textOf(row.title),
    url: textOf(row.url) || null,
  };
};

/** Turn the actor's dataset rows into the snapshot rows, one per Etsy id. A
 *  row that appears twice keeps the last copy, which is the newest page. */
export const normalizeActorRows = (raw: unknown): EtsySnapshotRow[] => {
  const rows = parseOrThrow(
    itemsSchema,
    raw,
    () => new Error("The Apify actor did not return a list of items."),
  ).map(rowOf);
  return [...new Map(rows.map((row) => [row.id, row])).values()];
};

const parseJsonText = parseJsonWith(() => {
  throw new Error("The snapshot is not valid JSON.");
});

/** Read a snapshot file's text. A malformed file or a duplicate Etsy id stops
 *  the import before any site write. */
export const parseSnapshotText = (text: string): EtsySnapshotRow[] => {
  const file = parseOrThrow(
    SnapshotFileSchema,
    parseJsonText(text),
    (issues) => new Error(`The snapshot is invalid: ${v.summarize(issues)}`),
  );
  ensureUnique(
    file.rows.map((row) => row.id),
    (id) => new Error(`The snapshot names Etsy listing ${id} more than once.`),
  );
  return file.rows;
};

/** The text written for a snapshot. */
export const snapshotText = (rows: readonly EtsySnapshotRow[]): string =>
  `${JSON.stringify({ rows, version: SNAPSHOT_VERSION }, null, 2)}\n`;
