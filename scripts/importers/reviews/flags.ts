import { parseArgs } from "@std/cli/parse-args";
import * as v from "valibot";
import {
  etsyCollection,
  facebookCollection,
  googleCollection,
} from "#scripts/importers/reviews/urls.ts";
import { NonNegativeIntSchema } from "#shared/validation/number.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

const ProviderSchema = v.picklist(["etsy", "facebook", "google"]);

export type Provider = v.InferOutput<typeof ProviderSchema>;

/** The name of the external source each provider owns. */
export const reviewSourceNames: Readonly<Record<Provider, string>> = {
  etsy: "Etsy reviews",
  facebook: "Facebook reviews",
  google: "Google reviews",
};

export type ReviewOptions = {
  readonly collectionUrl: string;
  readonly maxReviews: number;
  readonly plan: boolean;
  readonly provider: Provider;
  readonly tokenFile: string | null;
};

export const REVIEW_USAGE: Readonly<Record<Provider, string>> = {
  etsy: "Usage: deno task etsy:reviews --shop <url> [--max-reviews <count>] [--plan] [--token-file <file>]",
  facebook:
    "Usage: deno task facebook:reviews --page <url> [--max-reviews <count>] [--plan] [--token-file <file>]",
  google:
    "Usage: deno task google:reviews --place-id <id> [--max-reviews <count>] [--plan] [--token-file <file>]",
};

export class ReviewUsageError extends Error {}

type ReviewLimits = {
  readonly default: number;
  readonly min: number;
  readonly max: number;
};

type ProviderSpec = {
  readonly collection: (text: string) => string | null;
  readonly collectionFlag: string;
  readonly error: string;
  readonly limits: ReviewLimits;
};

const providerSpec = (
  collection: (text: string) => string | null,
  collectionFlag: string,
  error: string,
  min: number,
  defaultMax: number,
): ProviderSpec => ({
  collection,
  collectionFlag,
  error,
  limits: { default: defaultMax, max: 10_000, min },
});

const providers: Readonly<Record<Provider, ProviderSpec>> = {
  etsy: providerSpec(
    etsyCollection,
    "shop",
    "--shop needs an Etsy shop name or URL.",
    20,
    500,
  ),
  facebook: providerSpec(
    facebookCollection,
    "page",
    "--page needs an HTTPS Facebook page URL.",
    1,
    100,
  ),
  google: providerSpec(
    googleCollection,
    "place-id",
    "--place-id needs a Google Maps place ID.",
    1,
    100,
  ),
};

const reviewCount = (raw: string, limits: ReviewLimits): number =>
  parseOrThrow(
    v.pipe(
      NonNegativeIntSchema,
      v.minValue(limits.min),
      v.maxValue(limits.max),
    ),
    raw,
    () =>
      new ReviewUsageError(
        `--max-reviews needs a whole number from ${limits.min} to ${limits.max}.`,
      ),
  );

const providerOf = (value: string | undefined): Provider =>
  parseOrThrow(
    ProviderSchema,
    value,
    () => new ReviewUsageError("Choose etsy, facebook, or google."),
  );

export const parseReviewOptions = (args: readonly string[]): ReviewOptions => {
  const [rawProvider, ...rest] = args;
  const provider = providerOf(rawProvider);
  const spec = providers[provider];
  const parsed = parseArgs(rest, {
    boolean: ["plan"] as const,
    default: { "max-reviews": String(spec.limits.default), plan: false },
    string: ["max-reviews", "token-file", spec.collectionFlag] as const,
    unknown: (arg) => {
      throw new ReviewUsageError(`Unknown argument: ${arg}`);
    },
  });
  // parseArgs keeps positionals after `--` instead of calling `unknown`.
  if (parsed._.length > 0) {
    throw new ReviewUsageError(`Unknown argument: ${parsed._[0]}`);
  }
  const input = parsed[spec.collectionFlag]?.trim() ?? "";
  const collectionUrl = spec.collection(input);
  if (collectionUrl === null) {
    throw new ReviewUsageError(spec.error);
  }
  const tokenFile = parsed["token-file"]?.trim() ?? null;
  if (tokenFile === "")
    throw new ReviewUsageError("--token-file needs a value.");
  return {
    collectionUrl,
    maxReviews: reviewCount(parsed["max-reviews"], spec.limits),
    plan: parsed.plan,
    provider,
    tokenFile,
  };
};
