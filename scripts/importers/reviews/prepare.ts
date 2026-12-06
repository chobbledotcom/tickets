/** The pure review preparation: compare a scraped row with the stored review,
 *  decide which rows can be written, and keep the report statuses. */

import type {
  DatasetReview,
  ExternalClaim,
  ReviewFields,
  ScrapedReview,
  StoredReview,
} from "#scripts/importers/reviews/dataset.ts";
import { itemTargetOf, type WireItem } from "#shared/admin-api-item-links.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";

export type Status =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped"
  | "error"
  | "would-create"
  | "would-update";

export type RowReport = {
  readonly externalId: string | null;
  readonly note?: string;
  readonly reviewId?: number;
  readonly row: number;
  readonly status: Status;
};

export type ListedReview = ReviewFields & {
  readonly id: number;
  readonly items: readonly WireItem[];
};

type ReviewFacts = {
  readonly reviewsById: ReadonlyMap<number, StoredReview>;
  readonly sharedUrls: ReadonlySet<string | null>;
  readonly storedByUrl: ReadonlyMap<string, number>;
};

type ImportContext = ReviewFacts & {
  readonly linksById: ReadonlyMap<string, readonly ExternalClaim[]>;
};

export type LinkedReview = {
  readonly claim: ExternalClaim;
  readonly current: StoredReview;
};

export type WorkRow = ScrapedReview & {
  readonly linked: LinkedReview | undefined;
  readonly note?: string;
};

export type RowOutcome = Omit<RowReport, "externalId" | "row">;
export type PreparedRow = RowReport | WorkRow;

const sameReview = (a: ReviewFields, b: ReviewFields): boolean =>
  a.name === b.name &&
  a.date === b.date &&
  a.rating === b.rating &&
  a.text === b.text &&
  a.url === b.url;

export const sameTargets = (
  a: readonly ItemLinkTarget[],
  b: readonly ItemLinkTarget[],
): boolean =>
  a.length === b.length &&
  a.every((target, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      target.id === other.id &&
      target.kind === other.kind
    );
  });

const conflictingRows = (peers: readonly ScrapedReview[]): boolean => {
  const first = peers[0];
  return (
    first !== undefined &&
    peers.some((row) => !sameReview(row.fields, first.fields))
  );
};

const reviewFields = ["date", "name", "rating", "text", "url"] as const;

export const changesTo = (
  current: StoredReview,
  next: ReviewFields,
): Partial<ReviewFields> => {
  const changed = reviewFields.filter(
    (key) => current[key] !== next[key] && (key !== "url" || next.url !== null),
  );
  return Object.fromEntries(changed.map((key) => [key, next[key]]));
};

const toStoredReview = (review: ListedReview): StoredReview => ({
  date: review.date,
  id: review.id,
  items: review.items.map(itemTargetOf),
  name: review.name,
  rating: review.rating,
  text: review.text,
  url: review.url,
});

/** The facts every preparation pass reads from the scrape and the site. */
export type ReviewPlan = ReviewFacts & {
  readonly byExternalId: ReadonlyMap<string, readonly ScrapedReview[]>;
  readonly conflicts: ReadonlySet<string>;
  readonly scraped: readonly DatasetReview[];
};

/** Read the review facts once, before one or more preparation passes. */
export const planReviews = (
  scraped: readonly DatasetReview[],
  reviews: readonly ListedReview[],
): ReviewPlan => {
  const valid = scraped.filter((row): row is ScrapedReview => "fields" in row);
  const byExternalId = Map.groupBy(valid, (row) => row.externalId);
  const byUrl = Map.groupBy(valid, (row) => row.fields.url);
  return {
    byExternalId,
    conflicts: new Set(
      [...byExternalId]
        .filter(([, peers]) => conflictingRows(peers))
        .map(([id]) => id),
    ),
    reviewsById: new Map(
      reviews.map((review) => [review.id, toStoredReview(review)] as const),
    ),
    scraped,
    sharedUrls: new Set(
      [...byUrl]
        .filter(
          ([, peers]) => new Set(peers.map((peer) => peer.externalId)).size > 1,
        )
        .map(([url]) => url),
    ),
    storedByUrl: new Map(
      reviews.flatMap(({ id, url }) =>
        url === null ? [] : [[url, id] as const],
      ),
    ),
  };
};

const prepareFields = (
  row: ScrapedReview,
  linked: LinkedReview | undefined,
  context: ImportContext,
): PreparedRow => {
  const { externalId, fields, row: position } = row;
  const { url } = fields;
  if (url === null) return { ...row, linked };
  const owner = context.storedByUrl.get(url);
  const occupied = owner !== undefined && owner !== linked?.current.id;
  if (occupied && linked === undefined) {
    return {
      externalId,
      note: "A Tickets review already uses the URL.",
      row: position,
      status: "skipped",
    };
  }
  const note = occupied
    ? "Another Tickets review already uses the URL."
    : context.sharedUrls.has(url)
      ? "More than one scraped review uses the URL."
      : undefined;
  return note === undefined
    ? { ...row, linked }
    : { ...row, fields: { ...fields, url: null }, linked, note };
};

const prepareRow = (
  row: DatasetReview,
  byExternalId: ReadonlyMap<string, readonly ScrapedReview[]>,
  conflicts: ReadonlySet<string>,
  context: ImportContext,
): PreparedRow => {
  const { externalId, row: position } = row;
  const identity = { externalId, row: position };
  if (!("fields" in row))
    return { ...identity, note: row.reason, status: "skipped" };
  if (conflicts.has(row.externalId)) {
    return {
      ...identity,
      note: "The dataset has different reviews with the same ID.",
      status: "error",
    };
  }
  if (byExternalId.get(row.externalId)?.[0] !== row) {
    return {
      ...identity,
      note: "This review ID is repeated in the dataset.",
      status: "skipped",
    };
  }
  const claims = context.linksById.get(row.externalId) ?? [];
  const claim = claims[0];
  if (
    claims.length > 1 ||
    (claim !== undefined && claim.link_type !== "review")
  ) {
    return {
      ...identity,
      note: "The source already uses this ID for conflicting links.",
      status: "error",
    };
  }
  if (claim === undefined) return prepareFields(row, undefined, context);
  const current = context.reviewsById.get(claim.link_id);
  if (current === undefined) {
    return {
      ...identity,
      note: "The external link names a missing review.",
      reviewId: claim.link_id,
      status: "error",
    };
  }
  return prepareFields(row, { claim, current }, context);
};

/** Compare every scraped row with the links it meets. */
export const prepareReviewRows = (
  plan: ReviewPlan,
  claims: readonly ExternalClaim[],
): PreparedRow[] => {
  const context: ImportContext = {
    linksById: Map.groupBy(claims, (claim) => claim.external_id),
    reviewsById: plan.reviewsById,
    sharedUrls: plan.sharedUrls,
    storedByUrl: plan.storedByUrl,
  };
  return plan.scraped.map((row) =>
    prepareRow(row, plan.byExternalId, plan.conflicts, context),
  );
};

/** The rows that can be written. */
export const pendingRows = (prepared: readonly PreparedRow[]): WorkRow[] =>
  prepared.filter((row): row is WorkRow => "fields" in row);

export const reportCounts = (rows: readonly RowReport[]) => {
  const counts = new Map<Status, number>();
  const count = (status: Status) => counts.get(status) ?? 0;
  for (const { status } of rows) {
    // single-assignment-ignore: Count each status without storing the rows.
    counts.set(status, count(status) + 1);
  }
  return {
    created: count("created"),
    errors: count("error"),
    scraped: rows.length,
    skipped: count("skipped"),
    unchanged: count("unchanged"),
    updated: count("updated"),
    wouldCreate: count("would-create"),
    wouldUpdate: count("would-update"),
  };
};
