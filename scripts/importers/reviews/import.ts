import type { ApifyRunOptions } from "#scripts/importers/apify.ts";
import { attempt, type CommandDeps } from "#scripts/importers/command.ts";
import type { ReviewOptions } from "#scripts/importers/reviews/flags.ts";
import {
  type DatasetReview,
  type ReviewFields,
  reviewSourceNames,
  type ScrapedReview,
  scrapeReviews,
} from "#scripts/importers/reviews/scrape.ts";
import {
  createSource,
  type SiteSource,
  siteSources,
  sourceLinkRows,
  targetLinkRows,
} from "#scripts/importers/site.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { AdminApiExternalSourceLink } from "#shared/admin-api-external-sources.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

const reviewsResource = ADMIN_API_RESOURCES.reviews;

type StoredReview = ReviewFields & { readonly id: number };
type Status =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped"
  | "error"
  | "would-create"
  | "would-update";

type RowReport = {
  readonly externalId: string | null;
  readonly note?: string;
  readonly reviewId?: number;
  readonly row: number;
  readonly status: Status;
};

type ImportDeps = CommandDeps &
  Pick<ApifyRunOptions, "pollIntervalMs" | "sleep">;

type ImportContext = {
  readonly linksById: ReadonlyMap<
    string,
    readonly AdminApiExternalSourceLink[]
  >;
  readonly reviewsById: ReadonlyMap<number, StoredReview>;
  readonly sharedUrls: ReadonlySet<string | null>;
  readonly storedByUrl: ReadonlyMap<string, number>;
};

type WriteContext = { readonly transport: AdminApiTransport } & (
  | { readonly plan: true }
  | { readonly plan: false; readonly source: SiteSource }
);

type LinkedReview = {
  readonly claim: AdminApiExternalSourceLink;
  readonly current: StoredReview;
};

type WorkRow = ScrapedReview & {
  readonly linked: LinkedReview | undefined;
  readonly note?: string;
};

const sameReview = (a: ReviewFields, b: ReviewFields): boolean =>
  a.name === b.name &&
  a.date === b.date &&
  a.rating === b.rating &&
  a.text === b.text &&
  a.url === b.url;

const conflictingRows = (peers: readonly ScrapedReview[]): boolean => {
  const first = peers[0];
  return (
    first !== undefined &&
    peers.some((row) => !sameReview(row.fields, first.fields))
  );
};

const sourceFor = (
  sources: readonly SiteSource[],
  name: string,
  collectionUrl: string,
): SiteSource | null => {
  const matching = sources.filter((source) => source.name === name);
  if (matching.length > 1) {
    throw new Error(
      `The site has more than one source named ${name}. Keep one.`,
    );
  }
  const source = matching[0] ?? null;
  if (source !== null && source.urlPattern !== collectionUrl) {
    throw new Error(
      `The ${name} source points to a different collection. Use ${source.urlPattern} or check the source in Tickets.`,
    );
  }
  return source;
};

const reviewFields = ["date", "name", "rating", "text", "url"] as const;

const changesTo = (
  current: StoredReview,
  next: ReviewFields,
): Partial<ReviewFields> => {
  const changed = reviewFields.filter(
    (key) => current[key] !== next[key] && (key !== "url" || next.url !== null),
  );
  return Object.fromEntries(changed.map((key) => [key, next[key]]));
};

type RowOutcome = Omit<RowReport, "externalId" | "row">;
type PreparedRow = RowReport | WorkRow;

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

const create = async (
  externalId: string,
  fields: ReviewFields,
  context: WriteContext,
): Promise<RowOutcome> => {
  if (context.plan) return { status: "would-create" };
  const { review } = await adminApiWrite(
    context.transport,
    reviewsResource,
    "create",
    undefined,
    {
      ...fields,
      external_id: externalId,
      external_source_id: context.source.id,
    },
  );
  return { reviewId: review.id, status: "created" };
};

const update = async (
  claim: AdminApiExternalSourceLink,
  current: StoredReview,
  fields: ReviewFields,
  context: WriteContext,
): Promise<RowOutcome> => {
  const reviewId = current.id;
  const changes = changesTo(current, fields);
  if (Object.keys(changes).length === 0)
    return { reviewId, status: "unchanged" };
  const links = await targetLinkRows(context.transport, "review", reviewId);
  if (links.length > 1) {
    return {
      note: "This review has more than one external link.",
      reviewId,
      status: "skipped",
    };
  }
  if (links[0]?.id !== claim.id) {
    return {
      note: "The review's external link changed during the import.",
      reviewId,
      status: "error",
    };
  }
  if (context.plan) return { reviewId, status: "would-update" };
  await adminApiWrite(
    context.transport,
    reviewsResource,
    "update",
    reviewId,
    changes,
  );
  return { reviewId, status: "updated" };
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

const reportCounts = (rows: readonly RowReport[]) => {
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

const importRows = async (
  pending: readonly WorkRow[],
  context: WriteContext,
): Promise<RowReport[]> => {
  const rows: RowReport[] = [];
  for (const { externalId, fields, linked, note, row } of pending) {
    const outcome = await attempt(() =>
      linked === undefined
        ? create(externalId, fields, context)
        : update(linked.claim, linked.current, fields, context),
    );
    const report: RowOutcome =
      "error" in outcome
        ? { note: outcome.error, status: "error" }
        : outcome.value;
    const urlNote =
      note !== undefined && report.note === undefined ? { note } : {};
    // single-assignment-ignore: Keep reports in the actor's row order.
    rows.push({ ...report, ...urlNote, externalId, row });
  }
  return rows;
};

const reportSource = (
  name: string,
  existing: SiteSource | null,
  source: SiteSource | null,
  canImport: boolean,
) => ({
  id: source?.id ?? null,
  name,
  status:
    existing !== null
      ? "existing"
      : source !== null
        ? "created"
        : canImport
          ? "would-create"
          : "not-needed",
});

export const runReviewImport = async (
  options: ReviewOptions,
  deps: ImportDeps,
) => {
  const { transport } = deps;
  const { collectionUrl, plan, provider } = options;
  const name = reviewSourceNames[provider];
  // Check API access before starting a paid scrape.
  const [sources, reviewList] = await Promise.all([
    siteSources(transport),
    adminApiList(transport, reviewsResource),
  ]);
  if (reviewList.external_ids_enabled !== true) {
    throw new Error("This Tickets site cannot add reviews with external IDs.");
  }
  const { reviews } = reviewList;
  const existing = sourceFor(sources, name, collectionUrl);
  const existingLinks =
    existing === null ? [] : await sourceLinkRows(transport, existing.id);
  const scraped = await scrapeReviews(options, deps);
  const valid = scraped.filter((row) => "fields" in row);
  const byExternalId = Map.groupBy(valid, (row) => row.externalId);
  const conflicts = new Set(
    [...byExternalId]
      .filter(([, peers]) => conflictingRows(peers))
      .map(([id]) => id),
  );
  const byUrl = Map.groupBy(valid, (row) => row.fields.url);
  const context: ImportContext = {
    linksById: Map.groupBy(
      existingLinks.filter(
        (link): link is AdminApiExternalSourceLink & { external_id: string } =>
          link.external_id !== null,
      ),
      (link) => link.external_id,
    ),
    reviewsById: new Map(reviews.map((review) => [review.id, review])),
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
  const prepared = scraped.map((row) =>
    prepareRow(row, byExternalId, conflicts, context),
  );
  const pending = prepared.filter((row) => "fields" in row);
  const canImport = pending.length > 0;
  const source =
    existing ??
    (plan || !canImport
      ? null
      : await createSource(transport, name, collectionUrl));
  const reports = plan
    ? await importRows(pending, { plan, transport })
    : source === null
      ? []
      : await importRows(pending, { plan, source, transport });
  const rows = [
    ...prepared.filter((row) => "status" in row),
    ...reports,
  ].toSorted((a, b) => a.row - b.row);
  return {
    collectionUrl,
    plan,
    provider,
    rows,
    source: reportSource(name, existing, source, canImport),
    summary: reportCounts(rows),
  };
};
