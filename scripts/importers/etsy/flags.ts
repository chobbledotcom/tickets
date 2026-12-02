/** The arguments of the Etsy import tasks.
 *
 *  The command never guesses a missing operand. A flag that needs a value reads
 *  the next argument, and an unknown flag stops the run before any request.
 */

import { parseArgs } from "@std/cli/parse-args";
import { ensureUnique } from "#scripts/importers/etsy/unique.ts";

/** The snapshot path both commands use when the operator gives none. */
export const DEFAULT_SNAPSHOT = ".scratch/etsy-apify.json";

/** A bad command line. The entrypoint answers this with the usage text. */
export class EtsyUsageError extends Error {}

export type ScrapeOptions = {
  readonly command: "scrape";
  readonly country: string;
  readonly maxItems: number;
  readonly out: string;
  readonly shop: string;
  readonly tokenFile: string | null;
};

export type ImportOptions = {
  readonly command: "import";
  /** A snapshot currency to accept instead of the site's own. */
  readonly currency: string | null;
  readonly fuzzy: boolean;
  readonly imageLimit: number;
  readonly links: ReadonlyMap<string, number>;
  readonly minScore: number;
  readonly plan: boolean;
  readonly snapshot: string;
};

export type PriceOptions = {
  readonly command: "prices";
  readonly country: string;
  readonly currency: string | null;
  readonly plan: boolean;
  readonly tokenFile: string | null;
};

export type ReviewOptions = {
  readonly command: "reviews";
  readonly maxReviews: number;
  readonly plan: boolean;
  readonly shop: string;
  readonly tokenFile: string | null;
};

export type EtsyOptions =
  | ImportOptions
  | PriceOptions
  | ReviewOptions
  | ScrapeOptions;

/** The usage line each command answers. */
export const ETSY_USAGE: Readonly<Record<EtsyOptions["command"], string>> = {
  import:
    "Usage: deno task etsy:import [--snapshot <file>] [--plan] [--link <etsy-id>=<listing-id>] [--currency <code>] [--min-score <0..1>] [--no-fuzzy] [--images <count>]",
  prices:
    "Usage: deno task etsy:prices [--plan] [--currency <code>] [--country <code>] [--token-file <file>]",
  reviews:
    "Usage: deno task etsy:reviews --shop <url> [--max-reviews <count>] [--plan] [--token-file <file>]",
  scrape:
    "Usage: deno task etsy:scrape --shop <url> [--out <file>] [--max-items <count>] [--country <code>] [--token-file <file>]",
};

/** Read the operand of a flag that needs one. A flag with no operand after it
 *  reads as empty text. */
const requiredValue = (value: string | undefined, flag: string): string => {
  if (value === undefined || value === "") {
    throw new EtsyUsageError(`${flag} needs a value.`);
  }
  return value;
};

const optionalValue = (
  value: string | undefined,
  flag: string,
): string | undefined =>
  value === undefined ? undefined : requiredValue(value, flag);

/** A whole count of at least zero. */
const whole = (value: string, flag: string): number => {
  if (!/^\d+$/.test(value)) {
    throw new EtsyUsageError(`${flag} needs a whole number.`);
  }
  const count = Number(value);
  if (!Number.isSafeInteger(count)) {
    throw new EtsyUsageError(`${flag} needs a safe whole number.`);
  }
  return count;
};

/** A whole count of at least `minimum`. */
const countAtLeast = (value: string, flag: string, minimum: number): number => {
  const count = whole(value, flag);
  if (count < minimum) {
    throw new EtsyUsageError(`${flag} needs a number of ${minimum} or more.`);
  }
  return count;
};

/** A letter code, read and checked once. */
const code = (
  value: string,
  flag: string,
  letters: number,
  name: string,
): string => {
  const text = value.trim().toUpperCase();
  if (!new RegExp(`^[A-Z]{${letters}}$`).test(text)) {
    throw new EtsyUsageError(`${flag} needs a ${name}.`);
  }
  return text;
};

/** A currency code from an optional override, or null when the operator gave
 *  none. */
const readCurrency = (value: string | undefined): string | null =>
  value === undefined
    ? null
    : code(
        requiredValue(value, "--currency"),
        "--currency",
        3,
        "three-letter currency code",
      );

/** A quarter-turn score: a number from 0 to 1. */
const score = (value: string): number => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) {
    throw new EtsyUsageError("--min-score needs a number from 0 to 1.");
  }
  return number;
};

/** The review actor reads 20 to 10,000 reviews for each shop. */
const reviewCount = (value: string): number => {
  const count = whole(value, "--max-reviews");
  if (count < 20 || count > 10_000) {
    throw new EtsyUsageError("--max-reviews needs a number from 20 to 10000.");
  }
  return count;
};

/** A manual Etsy-to-listing pair. */
const linkPair = (value: string): readonly [string, number] => {
  const separator = value.indexOf("=");
  if (separator <= 0 || separator === value.length - 1) {
    throw new EtsyUsageError("--link needs <etsy-id>=<listing-id>.");
  }
  const etsyId = value.slice(0, separator).trim();
  if (etsyId === "") {
    throw new EtsyUsageError("--link needs a non-empty Etsy id.");
  }
  return [
    etsyId,
    countAtLeast(value.slice(separator + 1), "--link listing id", 1),
  ];
};

/** The manual links, with one pair per Etsy id. A repeated id stops the run. */
const linksOf = (values: readonly string[]): ReadonlyMap<string, number> => {
  const pairs = values.map(linkPair);
  ensureUnique(
    pairs.map(([id]) => id),
    (id) => new EtsyUsageError(`--link names ${id} more than once.`),
  );
  return new Map(pairs);
};

const tokenFile = (value: string | undefined): string | null =>
  optionalValue(value, "--token-file") ?? null;

/** The shop address both scraping commands require. */
const shop = (value: string | undefined): string => {
  const address = requiredValue(value, "--shop").trim();
  if (address === "") {
    throw new EtsyUsageError("--shop needs the Etsy shop address.");
  }
  return address;
};

/** A flag the command does not declare stops the run. */
const reject = (arg: string): never => {
  throw new EtsyUsageError(`Unknown argument: ${arg}`);
};

/** The arguments of the two commands that plan a write. Both read one switch
 *  and one token file. */
const planArgs = <
  const Defaults extends Record<string, string>,
  const Strings extends readonly string[],
>(
  args: readonly string[],
  defaults: Defaults,
  strings: Strings,
) =>
  parseArgs(args, {
    boolean: ["plan"] as const,
    default: { plan: false, ...defaults },
    string: strings,
    unknown: reject,
  });

/** The plan switch and the token file that both planning commands read. */
const planTail = (parsed: {
  readonly plan: boolean;
  readonly "token-file"?: string;
}) => ({
  plan: parsed.plan,
  tokenFile: tokenFile(parsed["token-file"]),
});

const readImport = (args: readonly string[]): ImportOptions => {
  const parsed = parseArgs(args, {
    boolean: ["fuzzy", "plan"] as const,
    collect: ["link"] as const,
    default: {
      fuzzy: true,
      images: "8",
      "min-score": "0.7",
      snapshot: DEFAULT_SNAPSHOT,
    },
    negatable: ["fuzzy"] as const,
    string: ["currency", "images", "link", "min-score", "snapshot"] as const,
    unknown: reject,
  });
  return {
    command: "import",
    currency: readCurrency(parsed.currency),
    fuzzy: parsed.fuzzy,
    imageLimit: countAtLeast(
      requiredValue(parsed.images, "--images"),
      "--images",
      0,
    ),
    links: linksOf(parsed.link),
    minScore: score(requiredValue(parsed["min-score"], "--min-score")),
    plan: parsed.plan,
    snapshot: requiredValue(parsed.snapshot, "--snapshot"),
  };
};

const readScrape = (args: readonly string[]): ScrapeOptions => {
  const parsed = parseArgs(args, {
    default: { country: "GB", "max-items": "40", out: DEFAULT_SNAPSHOT },
    string: ["country", "max-items", "out", "shop", "token-file"] as const,
    unknown: reject,
  });
  return {
    command: "scrape",
    country: code(parsed.country, "--country", 2, "two-letter country code"),
    maxItems: countAtLeast(parsed["max-items"], "--max-items", 1),
    out: requiredValue(parsed.out, "--out"),
    shop: shop(parsed.shop),
    tokenFile: tokenFile(parsed["token-file"]),
  };
};

const readPrices = (args: readonly string[]): PriceOptions => {
  const parsed = planArgs(args, { country: "GB" }, [
    "country",
    "currency",
    "token-file",
  ] as const);
  return {
    command: "prices",
    country: code(parsed.country, "--country", 2, "two-letter country code"),
    currency: readCurrency(parsed.currency),
    ...planTail(parsed),
  };
};

const readReviews = (args: readonly string[]): ReviewOptions => {
  const parsed = planArgs(args, { "max-reviews": "500" }, [
    "max-reviews",
    "shop",
    "token-file",
  ] as const);
  return {
    command: "reviews",
    maxReviews: reviewCount(parsed["max-reviews"]),
    shop: shop(parsed.shop),
    ...planTail(parsed),
  };
};

/** Read the command and its flags. */
export const parseEtsyOptions = (args: readonly string[]): EtsyOptions => {
  const [command, ...rest] = args;
  if (command === "import") return readImport(rest);
  if (command === "prices") return readPrices(rest);
  if (command === "reviews") return readReviews(rest);
  if (command === "scrape") return readScrape(rest);
  throw new EtsyUsageError(
    "The first argument must be import, prices, reviews, or scrape.",
  );
};
