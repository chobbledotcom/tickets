/** The review facts every provider answers, and the checks that read one
 *  actor row. All three providers build the same dataset, so the import loop
 *  never knows which provider supplied a row. */

import type { SiteSource } from "#scripts/importers/site.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import type { AdminApiExternalSourceLink } from "#shared/admin-api-external-sources.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { isRating } from "#shared/validation/rating.ts";

export type ReviewFields = {
  readonly date: string;
  readonly name: string;
  readonly rating: number | null;
  readonly text: string;
  readonly url: string | null;
};

export type ScrapedReview = {
  readonly externalId: string;
  readonly fields: ReviewFields;
  /** Links to save with a new review. Empty when the provider names none. */
  readonly items: readonly ItemLinkTarget[];
  readonly row: number;
};

export type SkippedReview = {
  readonly externalId: string | null;
  readonly reason: string;
  readonly row: number;
};

export type DatasetReview = ScrapedReview | SkippedReview;

/** One external link that claims a provider id. */
export type ExternalClaim = {
  readonly external_id: string;
  /** Set when this run created the link, so the write needs no fresh read. */
  readonly fresh?: boolean;
  readonly id: number;
  readonly link_id: number;
  readonly link_type: AdminApiExternalSourceLink["link_type"];
};

/** One stored review as the import reads it: the fields it compares, and the
 *  item links it keeps. */
export type StoredReview = ReviewFields & {
  readonly id: number;
  readonly items: readonly ItemLinkTarget[];
};

/** The facts a provider's legacy backfill reads from one stored review. */
export type ReviewSource = {
  readonly id: number;
  readonly url: string | null;
};

export type LegacyLinkInput = {
  readonly links: readonly AdminApiExternalSourceLink[];
  readonly plan: boolean;
  readonly reviews: readonly ReviewSource[];
  readonly source: SiteSource | null;
  readonly transport: AdminApiTransport;
};

export type LegacyLinker = (
  input: LegacyLinkInput,
) => Promise<readonly ExternalClaim[]>;

export type ActorRow = Readonly<Record<string, unknown>>;

export const asRow = (value: unknown): ActorRow =>
  typeof value === "object" && value !== null ? (value as ActorRow) : {};

export const readText = (value: unknown): string | null =>
  typeof value === "string" ? value.trim() || null : null;

export const readId = (value: unknown): string | null => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  const id = readText(value);
  return id !== null && /^[A-Za-z0-9_@.:|=+/-]+$/.test(id) ? id : null;
};

export const readRating = (value: unknown): number | null =>
  typeof value === "number" && isRating(value) ? value : null;

export const readDate = (value: unknown): string | null => {
  const text = readText(value);
  if (text === null) return null;
  if (
    text.length !== 10 &&
    (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ||
      !Number.isFinite(Date.parse(text)))
  ) {
    return null;
  }
  return parseDateString(text.slice(0, 10));
};

export const firstValue = <T>(
  parse: (value: unknown) => T | null,
  first: unknown,
  second: unknown,
): T | null => parse(first) ?? parse(second);

/** Reviews render as Markdown. Escape ASCII punctuation so provider text
 *  cannot introduce formatting, linked images, or automatically linked URLs. */
export const literalProse = (text: string): string =>
  text.replace(
    /^[ \t]+|[ \t]+$|[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/gm,
    (part) =>
      part.startsWith(" ") || part.startsWith("\t") ? "" : `\\${part}`,
  );

/** The external ids the source's links claim, including conflicting kinds. */
export const externalClaims = (
  links: readonly AdminApiExternalSourceLink[],
): ExternalClaim[] =>
  links.flatMap((link) =>
    link.external_id === null
      ? []
      : [
          {
            external_id: link.external_id,
            id: link.id,
            link_id: link.link_id,
            link_type: link.link_type,
          },
        ],
  );
