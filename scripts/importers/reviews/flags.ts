import { parseArgs } from "@std/cli/parse-args";
import {
  facebookCollection,
  googleCollection,
} from "#scripts/importers/reviews/urls.ts";

export type Provider = "google" | "facebook";

export type ReviewOptions = {
  readonly collectionUrl: string;
  readonly maxReviews: number;
  readonly plan: boolean;
  readonly provider: Provider;
  readonly tokenFile: string | null;
};

export const REVIEW_USAGE: Readonly<Record<Provider, string>> = {
  facebook:
    "Usage: deno task facebook:reviews --page <url> [--max-reviews <count>] [--plan] [--token-file <file>]",
  google:
    "Usage: deno task google:reviews --place-id <id> [--max-reviews <count>] [--plan] [--token-file <file>]",
};

export class ReviewUsageError extends Error {}

const defaultMaxReviews = "100";
const maxReviewLimit = 10_000;

const reviewCount = (raw: string): number => {
  const count = Number(raw);
  if (!/^\d+$/.test(raw) || count < 1 || count > maxReviewLimit) {
    throw new ReviewUsageError(
      "--max-reviews needs a whole number from 1 to 10000.",
    );
  }
  return count;
};

export const parseReviewOptions = (args: readonly string[]): ReviewOptions => {
  const [provider, ...rest] = args;
  if (provider !== "google" && provider !== "facebook") {
    throw new ReviewUsageError("Choose google or facebook.");
  }
  const collectionFlag = provider === "google" ? "place-id" : "page";
  const parsed = parseArgs(rest, {
    boolean: ["plan"] as const,
    default: { "max-reviews": defaultMaxReviews, plan: false },
    string: ["max-reviews", "token-file", collectionFlag] as const,
    unknown: (arg) => {
      throw new ReviewUsageError(`Unknown argument: ${arg}`);
    },
  });
  // parseArgs keeps positionals after `--` instead of calling `unknown`.
  if (parsed._.length > 0) {
    throw new ReviewUsageError(`Unknown argument: ${parsed._[0]}`);
  }
  const input = parsed[collectionFlag]?.trim() ?? "";
  const collectionUrl =
    provider === "google" ? googleCollection(input) : facebookCollection(input);
  if (collectionUrl === null) {
    throw new ReviewUsageError(
      provider === "google"
        ? "--place-id needs a Google Maps place ID."
        : "--page needs an HTTPS Facebook page URL.",
    );
  }
  const tokenFile = parsed["token-file"]?.trim() ?? null;
  if (tokenFile === "")
    throw new ReviewUsageError("--token-file needs a value.");
  return {
    collectionUrl,
    maxReviews: reviewCount(parsed["max-reviews"]),
    plan: parsed.plan,
    provider,
    tokenFile,
  };
};
