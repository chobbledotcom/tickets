/** The arguments of the Etsy listing import tasks.
 *
 *  The command never guesses a missing operand. A flag that needs a value reads
 *  the next argument, and an unknown flag stops the run before any request.
 */

/** The snapshot path both commands use when the operator gives none. */
export const DEFAULT_SNAPSHOT = ".scratch/etsy-apify.json";

const DEFAULT_IMAGE_LIMIT = 8;
const DEFAULT_MAX_ITEMS = 40;
const DEFAULT_END_PAGE = 2;
const DEFAULT_COUNTRY = "GB";
const DEFAULT_MIN_SCORE = 0.7;
const DEFAULT_MAX_REVIEWS = 500;

/** A bad command line. The entrypoint answers this with the usage text. */
export class EtsyUsageError extends Error {}

export type ScrapeOptions = {
  readonly command: "scrape";
  readonly country: string;
  readonly endPage: number;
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
    "Usage: deno task etsy:scrape --shop <url> [--out <file>] [--max-items <count>] [--end-page <count>] [--country <code>] [--token-file <file>]",
};

/** Read the operand of a flag that needs one. A flag after the name means the
 *  operand is missing. */
const operand = (
  args: readonly string[],
  index: number,
  flag: string,
): string => {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new EtsyUsageError(`${flag} needs a value.`);
  }
  return value;
};

/** A whole count of at least zero. */
const wholeCount = (value: string, flag: string): number => {
  if (!/^\d+$/.test(value)) {
    throw new EtsyUsageError(`${flag} needs a whole number.`);
  }
  const count = Number(value);
  if (!Number.isSafeInteger(count)) {
    throw new EtsyUsageError(`${flag} needs a safe whole number.`);
  }
  return count;
};

/** A whole count of at least one. */
const positiveCount = (value: string, flag: string): number => {
  const count = wholeCount(value, flag);
  if (count < 1)
    throw new EtsyUsageError(`${flag} needs a number of 1 or more.`);
  return count;
};

/** The review actor reads 20 to 10,000 reviews for each shop. */
const reviewCount = (value: string): number => {
  const count = wholeCount(value, "--max-reviews");
  if (count < 20 || count > 10_000) {
    throw new EtsyUsageError("--max-reviews needs a number from 20 to 10000.");
  }
  return count;
};

/** A quarter-turn score: a number from 0 to 1. */
const score = (value: string): number => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) {
    throw new EtsyUsageError("--min-score needs a number from 0 to 1.");
  }
  return number;
};

/** A currency code: three ASCII letters. The snapshot records the currency of
 *  each price separately. The import uses the site currency unless this
 *  override names another code. */
const currency = (value: string): string => {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new EtsyUsageError("--currency needs a three-letter currency code.");
  }
  return code;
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
  const listingId = positiveCount(
    value.slice(separator + 1),
    "--link listing id",
  );
  return [etsyId, listingId];
};

type FlagReader = {
  readonly read: (value: string) => void;
  readonly value: boolean;
};

const valueReader = (read: (value: string) => void): FlagReader => ({
  read,
  value: true,
});

const positiveReader = (
  flag: string,
  read: (value: number) => void,
): FlagReader =>
  valueReader((value) => {
    read(positiveCount(value, flag));
  });

const wholeReader = (flag: string, read: (value: number) => void): FlagReader =>
  valueReader((value) => {
    read(wholeCount(value, flag));
  });

const switchReader = (read: () => void): FlagReader => ({
  read,
  value: false,
});

/** One country code, read and checked once. */
const countryReader = (read: (value: string) => void): FlagReader =>
  valueReader((value) => {
    const code = value.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) {
      throw new EtsyUsageError("--country needs a two-letter country code.");
    }
    read(code);
  });

/** The plan switch, which writes nothing. */
const planReader = (read: (value: boolean) => void): FlagReader =>
  switchReader(() => read(true));

/** The Apify token file. */
const tokenFileReader = (read: (value: string) => void): FlagReader =>
  valueReader(read);

/** The shop address both scraping commands require. */
const shopReader = (state: { value: string | null }): FlagReader =>
  valueReader((value) => {
    state.value = value; // single-assignment-ignore: The flag parser records the shop once.
  });

const requiredShop = (state: { value: string | null }): string => {
  const value = state.value;
  if (value === null || value.trim() === "") {
    throw new EtsyUsageError("--shop needs the Etsy shop address.");
  }
  return value;
};

/** A shop slot that no flag has filled yet. */
const emptyShop = (): { value: string | null } => ({ value: null });

type CommonOptions = { country: string; tokenFile: string | null };

/** The two flags that scrape and price refresh both read. */
const commonReaders = (
  state: CommonOptions,
): Pick<Record<string, FlagReader>, "--country" | "--token-file"> => ({
  "--country": countryReader((value) => {
    state.country = value; // single-assignment-ignore: The flag parser records the country once.
  }),
  "--token-file": tokenFileReader((value) => {
    state.tokenFile = value; // single-assignment-ignore: The flag parser records the token file once.
  }),
});

/** Read a flag table in order. A flag that takes a value consumes the next
 *  argument. A flag that takes none reads its table entry alone. */
const readFlags = (
  args: readonly string[],
  readers: Readonly<Record<string, FlagReader>>,
): void => {
  // single-assignment-ignore: The flag reader walks its arguments once.
  for (let index = 1; index < args.length; index += 1) {
    const name = args[index] as string;
    const reader = readers[name];
    if (reader === undefined)
      throw new EtsyUsageError(`Unknown argument: ${name}`);
    const value = reader.value ? operand(args, index, name) : "";
    reader.read(value);
    if (reader.value) index += 1; // single-assignment-ignore: The flag reader consumes the operand.
  }
};

const readImport = (args: readonly string[]): ImportOptions => {
  let snapshot = DEFAULT_SNAPSHOT; // single-assignment-ignore: The flag parser records each option as it reads it.
  let plan = false; // single-assignment-ignore: The flag parser records each option as it reads it.
  let currencyCode: string | null = null; // single-assignment-ignore: The flag parser records each option as it reads it.
  let minScore = DEFAULT_MIN_SCORE; // single-assignment-ignore: The flag parser records each option as it reads it.
  let fuzzy = true; // single-assignment-ignore: The flag parser records each option as it reads it.
  let imageLimit = DEFAULT_IMAGE_LIMIT; // single-assignment-ignore: The flag parser records each option as it reads it.
  const links = new Map<string, number>();
  readFlags(args, {
    "--currency": valueReader((value) => {
      currencyCode = currency(value);
    }),
    "--images": wholeReader("--images", (value) => {
      imageLimit = value;
    }),
    "--link": valueReader((value) => {
      const [etsyId, listingId] = linkPair(value);
      if (links.has(etsyId)) {
        throw new EtsyUsageError(`--link names ${etsyId} more than once.`);
      }
      links.set(etsyId, listingId); // single-assignment-ignore: The link map records each manual pair once.
    }),
    "--min-score": valueReader((value) => {
      minScore = score(value);
    }),
    "--no-fuzzy": switchReader(() => {
      fuzzy = false;
    }),
    "--plan": planReader((value) => {
      plan = value;
    }),
    "--snapshot": valueReader((value) => {
      snapshot = value;
    }),
  });
  return {
    command: "import",
    currency: currencyCode,
    fuzzy,
    imageLimit,
    links,
    minScore,
    plan,
    snapshot,
  };
};

const readScrape = (args: readonly string[]): ScrapeOptions => {
  let out = DEFAULT_SNAPSHOT; // single-assignment-ignore: The flag parser records each option as it reads it.
  let maxItems = DEFAULT_MAX_ITEMS; // single-assignment-ignore: The flag parser records each option as it reads it.
  let endPage = DEFAULT_END_PAGE; // single-assignment-ignore: The flag parser records each option as it reads it.
  const common: CommonOptions = {
    country: DEFAULT_COUNTRY,
    tokenFile: null,
  };
  const shop = emptyShop();
  readFlags(args, {
    ...commonReaders(common),
    "--end-page": positiveReader("--end-page", (value) => {
      endPage = value;
    }),
    "--max-items": positiveReader("--max-items", (value) => {
      maxItems = value;
    }),
    "--out": valueReader((value) => {
      out = value;
    }),
    "--shop": shopReader(shop),
  });
  const shopValue = requiredShop(shop);
  return {
    command: "scrape",
    country: common.country,
    endPage,
    maxItems,
    out,
    shop: shopValue,
    tokenFile: common.tokenFile,
  };
};

const readPrices = (args: readonly string[]): PriceOptions => {
  let currencyCode: string | null = null; // single-assignment-ignore: The flag parser records each option as it reads it.
  let plan = false; // single-assignment-ignore: The flag parser records each option as it reads it.
  const common: CommonOptions = {
    country: DEFAULT_COUNTRY,
    tokenFile: null,
  };
  readFlags(args, {
    ...commonReaders(common),
    "--currency": valueReader((value) => {
      currencyCode = currency(value);
    }),
    "--plan": switchReader(() => {
      plan = true;
    }),
  });
  return {
    command: "prices",
    country: common.country,
    currency: currencyCode,
    plan,
    tokenFile: common.tokenFile,
  };
};

const readReviews = (args: readonly string[]): ReviewOptions => {
  let maxReviews = DEFAULT_MAX_REVIEWS; // single-assignment-ignore: The flag parser records each option as it reads it.
  let plan = false; // single-assignment-ignore: The flag parser records each option as it reads it.
  let tokenFile: string | null = null; // single-assignment-ignore: The flag parser records each option as it reads it.
  const shop: { value: string | null } = { value: null };
  const enablePlan = () => {
    plan = true;
  };
  readFlags(args, {
    "--max-reviews": valueReader((value) => {
      maxReviews = reviewCount(value);
    }),
    "--plan": switchReader(enablePlan),
    "--shop": shopReader(shop),
    "--token-file": tokenFileReader((value) => {
      tokenFile = value;
    }),
  });
  const shopValue = requiredShop(shop);
  return {
    command: "reviews",
    maxReviews,
    plan,
    shop: shopValue,
    tokenFile,
  };
};

/** Read the command and its flags. */
export const parseEtsyOptions = (args: readonly string[]): EtsyOptions => {
  const command = args[0];
  if (command === "import") return readImport(args);
  if (command === "prices") return readPrices(args);
  if (command === "reviews") return readReviews(args);
  if (command === "scrape") return readScrape(args);
  throw new EtsyUsageError(
    "The first argument must be import, prices, reviews, or scrape.",
  );
};
