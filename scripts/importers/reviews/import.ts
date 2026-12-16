import { mapSequential } from "#fp";
import type { ApifyRunOptions } from "#scripts/importers/apify.ts";
import { attempt, type CommandDeps } from "#scripts/importers/command.ts";
import {
  type DatasetReview,
  externalClaims,
  type LegacyLinker,
  type ReviewFields,
} from "#scripts/importers/reviews/dataset.ts";
import {
  etsyLegacyLinks,
  scrapeEtsyReviews,
} from "#scripts/importers/reviews/etsy.ts";
import {
  type Provider,
  type ReviewOptions,
  reviewSourceNames,
} from "#scripts/importers/reviews/flags.ts";
import {
  changesTo,
  type LinkedReview,
  pendingRows,
  planReviews,
  prepareReviewRows,
  type RowOutcome,
  type RowReport,
  reportCounts,
  sameTargets,
  type WorkRow,
} from "#scripts/importers/reviews/prepare.ts";
import { scrapeReviews } from "#scripts/importers/reviews/scrape.ts";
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
import { wireReviewItemTargets } from "#shared/admin-api-item-links.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type ItemLinkTarget,
  itemLinkTargets,
} from "#shared/item-links/target.ts";

const reviewsResource = ADMIN_API_RESOURCES.reviews;

type ImportDeps = CommandDeps &
  Pick<ApifyRunOptions, "pollIntervalMs" | "sleep">;

type WriteContext = { readonly transport: AdminApiTransport } & (
  | { readonly plan: true }
  | { readonly plan: false; readonly source: SiteSource }
);

type Scraper = (
  options: ReviewOptions,
  deps: ApifyRunOptions,
  transport: AdminApiTransport,
) => Promise<DatasetReview[]>;

const noLegacyLinks: LegacyLinker = () => Promise.resolve([]);

const scrapers: Readonly<Record<Provider, Scraper>> = {
  etsy: scrapeEtsyReviews,
  facebook: scrapeReviews,
  google: scrapeReviews,
};

const legacyLinkers: Readonly<Record<Provider, LegacyLinker>> = {
  etsy: etsyLegacyLinks,
  facebook: noLegacyLinks,
  google: noLegacyLinks,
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

const create = async (
  externalId: string,
  fields: ReviewFields,
  items: readonly ItemLinkTarget[],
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
      ...(items.length === 0 ? {} : { items: wireReviewItemTargets(items) }),
      external_id: externalId,
      external_source_id: context.source.id,
    },
  );
  return { reviewId: review.id, status: "created" };
};

const update = async (
  linked: LinkedReview,
  fields: ReviewFields,
  nextItems: readonly ItemLinkTarget[],
  context: WriteContext,
): Promise<RowOutcome> => {
  const { claim, current } = linked;
  const reviewId = current.id;
  const changes = changesTo(current, fields);
  const items = itemLinkTargets.unique([...current.items, ...nextItems]);
  const itemsChanged = !sameTargets(current.items, items);
  const pendingLink = claim.id < 0;
  if (Object.keys(changes).length === 0 && !itemsChanged && !pendingLink) {
    return { reviewId, status: "unchanged" };
  }
  if (!pendingLink && claim.fresh !== true) {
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
  }
  if (context.plan) {
    return {
      reviewId,
      status: "would-update",
      ...(pendingLink ? { note: "This review has no external link yet." } : {}),
    };
  }
  await adminApiWrite(context.transport, reviewsResource, "update", reviewId, {
    ...changes,
    ...(itemsChanged ? { items: wireReviewItemTargets(items) } : {}),
  });
  return { reviewId, status: "updated" };
};

const importRows = (
  pending: readonly WorkRow[],
  context: WriteContext,
): Promise<RowReport[]> =>
  mapSequential(
    async ({
      externalId,
      fields,
      items,
      linked,
      note,
      row,
    }: WorkRow): Promise<RowReport> => {
      const outcome = await attempt(() =>
        linked === undefined
          ? create(externalId, fields, items, context)
          : update(linked, fields, items, context),
      );
      const report: RowOutcome =
        "error" in outcome
          ? { note: outcome.error, status: "error" }
          : outcome.value;
      const urlNote =
        note !== undefined && report.note === undefined ? { note } : {};
      return { ...report, ...urlNote, externalId, row };
    },
  )(pending);

const sourceStatus = (
  existing: SiteSource | null,
  source: SiteSource | null,
  canImport: boolean,
): "existing" | "created" | "would-create" | "not-needed" => {
  if (existing !== null) return "existing";
  if (source !== null) return "created";
  return canImport ? "would-create" : "not-needed";
};

const reportSource = (
  name: string,
  existing: SiteSource | null,
  source: SiteSource | null,
  canImport: boolean,
) => ({
  id: source?.id ?? null,
  name,
  status: sourceStatus(existing, source, canImport),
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
  const scraped = await scrapers[provider](options, deps, transport);
  const reviewPlan = planReviews(scraped, reviews);
  const synthetic = await legacyLinkers[provider]({
    links: existingLinks,
    plan: true,
    reviews,
    source: null,
    transport,
  });
  const firstPrepared = prepareReviewRows(reviewPlan, [
    ...externalClaims(existingLinks),
    ...synthetic,
  ]);
  const firstPending = pendingRows(firstPrepared);
  const source =
    existing ??
    (plan || firstPending.length === 0
      ? null
      : await createSource(transport, name, collectionUrl));
  const applied =
    plan || source === null
      ? synthetic
      : await legacyLinkers[provider]({
          links: existingLinks,
          plan: false,
          reviews,
          source,
          transport,
        });
  const prepared =
    plan || source === null || (synthetic.length === 0 && applied.length === 0)
      ? firstPrepared
      : prepareReviewRows(reviewPlan, [
          ...externalClaims(existingLinks),
          ...applied,
        ]);
  const pending = pendingRows(prepared);
  const canImport = pending.length > 0;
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
