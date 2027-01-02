import * as v from "valibot";
import { CliError } from "#cli/errors.ts";
import {
  formatTransferIssues,
  type ListingData,
  ListingDataSchema,
} from "#features/catalog-transfer/schema.ts";
import { frontmatterBlock } from "#shared/frontmatter.ts";
import { matchKey } from "#shared/keys.ts";
import { storedListingFields } from "#shared/listings/fields.ts";
import type { CatalogProduct } from "./product-catalog/parse.ts";
import type { CategoryEntry } from "./product-catalog.ts";

/** A row the importer matches by name: the listing list the API returns. */
export type ApiNamedLike = { id: number; name: string };

/** The ids of the listings the site considers the same name as the title: the
 * server's name registry trims and folds case, so the importer matches the
 * same way instead of failing a create with a duplicate. */
export const matchedIds = (
  title: string,
  existing: readonly ApiNamedLike[],
): number[] =>
  existing
    .filter((listing) => matchKey(listing.name) === matchKey(title))
    .map((listing) => listing.id);

/** The server keeps one namespace for listings and groups, so a create that
 * takes the other kind's name fails after the import has already written
 * attributes, options, and groups. Refuse every such name before the first
 * write: a product title that a group holds, a product title that a category
 * of the same catalog holds, a category name that a listing holds, and two
 * categories under one folded name. A product title that an existing listing
 * holds is not refused here: that match is the plan's own conflict path. */
export const ensureNamespaceFree = (
  products: readonly CatalogProduct[],
  categoryEntries: readonly CategoryEntry[],
  listings: readonly ApiNamedLike[],
  groups: readonly ApiNamedLike[],
): void => {
  const byFoldedName = (
    rows: readonly ApiNamedLike[],
  ): Map<string, ApiNamedLike> =>
    new Map(rows.map((row) => [matchKey(row.name), row]));
  const groupsByName = byFoldedName(groups);
  const listingsByName = byFoldedName(listings);
  for (const group of Map.groupBy(categoryEntries, (entry) =>
    matchKey(entry.name),
  ).values()) {
    const [seen, duplicate] = group;
    if (duplicate !== undefined) {
      throw new Error(
        `the categories '${seen!.slug}' and '${duplicate.slug}' are both named '${duplicate.name}'; rename one and rerun`,
      );
    }
  }
  const categoryByName = new Map(
    categoryEntries.map((entry) => [matchKey(entry.name), entry]),
  );
  for (const product of products) {
    const group = groupsByName.get(matchKey(product.title));
    if (group !== undefined) {
      throw new Error(
        `a group named '${group.name}' already exists (id ${group.id}); a listing cannot take a group's name, so rename one and rerun`,
      );
    }
    const category = categoryByName.get(matchKey(product.title));
    if (category !== undefined) {
      throw new Error(
        `the product '${product.title}' and the category '${category.name}' share a name; rename one and rerun`,
      );
    }
  }
  for (const entry of categoryEntries) {
    const listing = listingsByName.get(matchKey(entry.name));
    if (listing !== undefined) {
      throw new Error(
        `a listing named '${listing.name}' already exists (id ${listing.id}); a group cannot take a listing's name, so rename one and rerun`,
      );
    }
  }
};

/** The flags the Markdown Frontmatter Importer accepts. */
export type ImportFlags = {
  dir: string | undefined;
  plan: boolean;
  update: boolean;
};

const stepImportFlags = (
  args: readonly string[],
  index: number,
  flags: ImportFlags,
): ImportFlags => {
  if (index >= args.length) return flags;
  const arg = args[index];
  if (arg === "--plan") {
    return stepImportFlags(args, index + 1, { ...flags, plan: true });
  }
  if (arg === "--update") {
    return stepImportFlags(args, index + 1, { ...flags, update: true });
  }
  if (arg === "--dir") {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new CliError("usage", "--dir requires a directory");
    }
    return stepImportFlags(args, index + 2, { ...flags, dir: value });
  }
  throw new CliError("usage", `unknown argument: ${arg}`);
};

/** Read the importer's flags. `--dir` needs its own operand: a missing one or
 *  one that reads as another flag is an error, not a silent default. Any
 *  other argument is an error too, so a mistyped flag cannot silently change
 *  nothing. */
export const parseImportFlags = (args: readonly string[]): ImportFlags =>
  stepImportFlags(args, 0, { dir: undefined, plan: false, update: false });

/** Minor-unit price for a whole-pound hire price. */
export const minorUnits = (pounds: number): number => Math.round(pounds * 100);

/** The booking-page description: the site's own subtitle, spec list, and
 * what-is-included list, in that order. */
export const composeDescription = (product: CatalogProduct): string =>
  [
    ...(product.subtitle !== "" ? [product.subtitle] : []),
    ...(product.specs.length > 0
      ? [
          [
            "### Specifications",
            ...product.specs.map((spec) => `- ${spec.name}: ${spec.value}`),
          ].join("\n"),
        ]
      : []),
    ...(product.features.length > 0
      ? [
          [
            "### What's included",
            ...product.features.map((feature) => `- ${feature}`),
          ].join("\n"),
        ]
      : []),
  ].join("\n\n");

/** The catalog transfer data for one product. Prices are minor units; the
 *  day-count prices carry the rental period options. The listing's own cap is
 *  the strictest option's: one selector governs every day count, so the
 *  loosest option's limit must not override a tighter one. */
export const listingData = (product: CatalogProduct): ListingData => {
  const maxDays = Math.max(...product.options.map((option) => option.days));
  const dayPrices = Object.fromEntries(
    product.options.map((option) => [
      String(option.days),
      minorUnits(option.unit_price),
    ]),
  );
  // The site caps a daily listing's bookable quantity per date by
  // max_attendees, so the catalog's own quantity limit is the capacity: a
  // fixed 1 would leave every multi-unit option unable to sell past one
  // unit on a date.
  const maxQuantity = Math.min(
    ...product.options.map((option) => option.max_quantity),
  );
  return {
    customisableDays: true,
    dayPrices,
    description: composeDescription(product),
    durationDays: maxDays,
    fields: storedListingFields("email,phone,address"),
    hidden: true,
    listingType: "daily",
    maxAttendees: maxQuantity,
    maxQuantity,
    name: product.title,
  };
};

/** The listing data, refused with the catalog schema's own message when the
 *  admin importer would not accept it. `filename` names the product in the
 *  refusal. */
export const checkedListingData = (
  filename: string,
  data: ListingData,
): ListingData => {
  const result = v.safeParse(ListingDataSchema, data);
  if (result.success) return result.output;
  throw new Error(`${filename}: ${formatTransferIssues(result.issues)}`);
};

/** Insert or replace the tickets ids in a product file's frontmatter, before
 *  the closing fence. A stored placeholder (`tickets_id:` with no value) is
 *  replaced like any stored value, so a partly stamped file still stamps.
 *  Only the frontmatter block is touched: a body that mentions tickets_id
 *  stays as it is. */
export const withTicketsMeta = (
  text: string,
  meta: { id: number; slug: string },
): string => {
  // The file keeps its own line endings: a stamp must stay a two-line
  // change, not rewrite every body line of a CRLF file.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const normalized = text.replaceAll("\r\n", "\n");
  const [full, frontBlock] = /^---\n([\s\S]*?)\n---/.exec(normalized) ?? [];
  if (full === undefined || frontBlock === undefined) return text;
  const front = frontBlock
    .split("\n")
    .filter((line) => !/^tickets_(id|slug):/.test(line))
    .join("\n");
  const insertion = `tickets_id: ${meta.id}\ntickets_slug: ${meta.slug}`;
  return `---\n${front}\n${insertion}\n---${normalized.slice(full.length)}`.replaceAll(
    "\n",
    eol,
  );
};

/** The option id of one attribute value, keyed "AttributeName\nOptionText". */
export const optionKey = (name: string, value: string): string =>
  `${name}\n${value}`;

/** Refuse to stamp a file whose text changed since the import read it: the
 *  stamp is written from the snapshot every decision read, so the write
 *  would discard the editor's newer content. The listing already exists, so
 *  the refusal names its id and the way to stamp the file afterwards. */
export const refuseChangedFile = (
  file: string,
  snapshot: string,
  current: string,
  listingId: number,
): void => {
  if (snapshot === current) return;
  throw new Error(
    `${file} changed while the import ran; the listing holds id ${listingId}. Add the tickets_id and tickets_slug lines to the file by hand, or rerun with --update to stamp it`,
  );
};

/** The option ids a product selects, in the order its file lists them. The
 * importer creates every option the catalog vocabulary plans, so a missing id
 * names a real gap and stops the import. Null ids mean that the site has
 * attributes turned off, so the product selects nothing. */
export const resolveOptionIds = (
  product: CatalogProduct,
  optionIds: ReadonlyMap<string, number> | null,
): number[] | null => {
  if (optionIds === null) return null;
  return product.filterAttributes.map((attribute) => {
    const id = optionIds.get(optionKey(attribute.name, attribute.value));
    if (id === undefined) {
      throw new Error(
        `${product.filename}: no option id for ${attribute.name}: ${attribute.value}`,
      );
    }
    return id;
  });
};

/** The tickets id a product file already stores, when it has one. */
export const storedTicketsId = (
  filename: string,
  text: string,
): number | null => {
  // Only the frontmatter block counts: a body line that repeats the field
  // name must not make the importer skip a product it never imported.
  const block = frontmatterBlock(text);
  if (block === null) return null;
  const blank = block.match(/^tickets_id:\s*$/m);
  if (blank) return null;
  const match = block.match(/^tickets_id: (.+)$/m);
  if (!match || match[1] === undefined) return null;
  const id = Number(match[1]);
  // A stored id names one listing; anything that cannot be one must stop the
  // import instead of reading as absent and creating a duplicate.
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error(
      `${filename}: tickets_id must be a positive whole number, not ${match[1].trim()}`,
    );
  }
  return id;
};

/** The fields each import action carries. A skip-conflict, skip-ambiguous, or
 *  update plan carries the matched listing's ids, because only those actions
 *  need them. */
type ImportPlanFields = {
  create: object;
  "skip-ambiguous": { listingIds: number[] };
  "skip-conflict": { listingId: number };
  "skip-imported": object;
  update: { listingId: number };
};

/** One thing the importer may do with a product file. */
export type ImportAction = keyof ImportPlanFields;

/** What the importer may do with one product file: the plan of action `A`,
 *  or of any action when `A` is left out. */
export type ImportPlan<A extends ImportAction = ImportAction> = {
  [Key in A]: { action: Key } & ImportPlanFields[Key];
}[A];

/** Decide one product's action. A file that stores a tickets id is imported
 *  only when the stamp names a live listing of the product's own name: the
 *  site may have deleted the listing, or the import may point at another
 *  site, and a skipped file would keep the invalid reference forever. A
 *  title that matches one existing listing is the operator's choice: the
 *  importer never overwrites an unrelated listing without --update. A title
 *  that matches several is always skipped: the operator renames one first. */
export const resolveImportPlan = (
  stored: { filename: string; id: number; title: string } | null,
  matchedIds: readonly number[],
  update: boolean,
  listings: readonly ApiNamedLike[],
): ImportPlan => {
  if (stored !== null) {
    const listing = listings.find((item) => item.id === stored.id);
    if (listing === undefined) {
      throw new Error(
        `${stored.filename}: tickets_id ${stored.id} names no listing on the site; restore the listing or delete the stamp from the file`,
      );
    }
    if (matchKey(listing.name) !== matchKey(stored.title)) {
      throw new Error(
        `${stored.filename}: tickets_id ${stored.id} names listing '${listing.name}', not '${stored.title}'; delete the stamp from the file or rename one and rerun`,
      );
    }
    return { action: "skip-imported" };
  }
  const [firstMatch] = matchedIds;
  if (firstMatch === undefined) return { action: "create" };
  if (matchedIds.length > 1) {
    return { action: "skip-ambiguous", listingIds: [...matchedIds] };
  }
  return update
    ? { action: "update", listingId: firstMatch }
    : { action: "skip-conflict", listingId: firstMatch };
};
