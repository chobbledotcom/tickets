/** One Etsy snapshot row to one Tickets listing, and the run that walks the
 *  whole snapshot.
 *
 *  A row either links to a listing the site already has or creates a hidden
 *  one. The Etsy id is the durable link. An existing listing takes its price
 *  and description; it keeps its name, visibility and links.
 */

import { attempt } from "#scripts/importers/command.ts";
import type { ImportOptions } from "#scripts/importers/etsy/flags.ts";
import { mirrorImages } from "#scripts/importers/etsy/images.ts";
import {
  chooseListing,
  cleanListingName,
  type ListingChoice,
  type ListingRef,
} from "#scripts/importers/etsy/match.ts";
import {
  emptyImageReport,
  type ImportReport,
  type RowImageReport,
  type RowReport,
  summarize,
} from "#scripts/importers/etsy/report.ts";
import {
  createEtsySource,
  ETSY_SOURCE_NAME,
  etsySourceOrNull,
  listingClaimConflict,
  requiredEtsySource,
  resolveCurrency,
  type SiteImage,
  type SiteLink,
  siteImages,
  siteListings,
  sourceLinks,
} from "#scripts/importers/etsy/site.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";
import type { SiteSource } from "#scripts/importers/site.ts";
import {
  type AdminApiTransport,
  adminApiChildCreate,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { toMinorUnits } from "#shared/currency.ts";
import type {
  CreateListingBody,
  UpdateListingBody,
} from "#shared/records/listing-body.ts";

/** The price this run may write, or null when it may not. A price in another
 *  currency is never converted: the site stores one currency. */
const priceOf = (
  row: EtsySnapshotRow,
  wanted: string | null,
): number | null => {
  const price = row.price;
  if (price === null || wanted === null || price.currency !== wanted) {
    return null;
  }
  return toMinorUnits(price.amount, wanted);
};

/** The body that creates one hidden product listing. The price is zero when
 *  the snapshot does not name a price in the wanted currency. */
const listingBody = (
  row: EtsySnapshotRow,
  price: number | null,
): CreateListingBody => ({
  description: row.description,
  fields: "email",
  hidden: true,
  listing_type: "standard",
  max_attendees: 100,
  max_quantity: 10,
  name: cleanListingName(row.title),
  unit_price: price ?? 0,
});

type ImportableChoice = Exclude<
  ListingChoice,
  { kind: "ambiguous" | "broken-link" | "manual-missing" | "no-title" }
>;

type FaultChoice = Exclude<ListingChoice, ImportableChoice>;

const isImportable = (choice: ListingChoice): choice is ImportableChoice =>
  choice.kind !== "ambiguous" &&
  choice.kind !== "broken-link" &&
  choice.kind !== "manual-missing" &&
  choice.kind !== "no-title";

/** The operator-facing reason a choice cannot be imported. */
const choiceError = (choice: FaultChoice): string => {
  switch (choice.kind) {
    case "ambiguous":
      return `Several listings match this Etsy title: ${choice.candidates
        .map((listing) => listing.name)
        .join(", ")}. Use --link to choose one.`;
    case "broken-link":
      return `The Etsy link points to listing ${choice.linkId}, which is not on the site.`;
    case "manual-missing":
      return `--link names listing ${choice.listingId}, which is not on the site.`;
    case "no-title":
      return "The Etsy row has no title.";
  }
};

/** What one row did, and which listing it touched. */
type RowFacts = {
  readonly action: RowReport["action"];
  readonly errors: readonly string[];
  readonly images: RowImageReport;
  readonly listingId: number | null;
  readonly price: RowReport["price"];
};

/* jscpd:ignore-start -- static data, not code */
const VIA: Readonly<Record<ImportableChoice["kind"], RowReport["via"]>> = {
  create: "create",
  exact: "exact",
  fuzzy: "fuzzy",
  linked: "link",
  manual: "manual",
};
/* jscpd:ignore-end */

const resultRow = (
  row: EtsySnapshotRow,
  choice: ImportableChoice,
  facts: RowFacts,
): RowReport => ({
  action: facts.action,
  errors: facts.errors,
  etsyId: row.id,
  images: facts.images,
  listingId: facts.listingId,
  price: facts.price,
  score: choice.kind === "fuzzy" ? choice.score : null,
  title: row.title,
  via: VIA[choice.kind],
});

/** The action a plan names for each choice. */
/* jscpd:ignore-start -- static data, not code */
const PLAN_ACTION: Readonly<
  Record<ImportableChoice["kind"], RowReport["action"]>
> = {
  create: "would-create",
  exact: "would-link",
  fuzzy: "would-link",
  linked: "would-update",
  manual: "would-link",
};
/* jscpd:ignore-end */

/** The price status one known or pending price answers. */
const priceStatusOf = (price: number | null): RowReport["price"] =>
  price === null ? "pending" : "updated";

const planReport = (
  row: EtsySnapshotRow,
  choice: ImportableChoice,
  price: number | null,
): RowReport =>
  resultRow(row, choice, {
    action: PLAN_ACTION[choice.kind],
    errors: [],
    images: emptyImageReport(),
    listingId: choice.kind === "create" ? null : choice.listing.id,
    price: priceStatusOf(price),
  });

const errorRow = (row: EtsySnapshotRow, message: string): RowReport => ({
  action: "error",
  errors: [message],
  etsyId: row.id,
  images: emptyImageReport(),
  listingId: null,
  price: "pending",
  score: null,
  title: row.title,
  via: null,
});

/** The handles one row's decisions need. */
type RowSite = {
  readonly images: readonly SiteImage[];
  readonly listings: readonly ListingRef[];
  readonly links: ReadonlyMap<string, SiteLink>;
  readonly request: typeof fetch;
  readonly source: SiteSource | null;
  readonly transport: AdminApiTransport;
};

/** Link one row's listing to its Etsy id. A link fault leaves the listing
 *  untouched for the next run, so it answers the fault and not a throw. */
const linkRow = async (
  site: RowSite,
  listingId: number,
  etsyId: string,
): Promise<string | null> => {
  const linked = await attempt(async () => {
    await adminApiChildCreate(
      site.transport,
      ADMIN_API_RESOURCES["external-sources"],
      "links",
      requiredEtsySource(site.source).id,
      {
        exclusive_target: true,
        external_id: etsyId,
        link_id: listingId,
        link_type: "listing",
      },
    );
  });
  return "error" in linked ? linked.error : null;
};

/** Write one listing's writable fields. */
export const updateListing = async (
  transport: AdminApiTransport,
  listingId: number,
  body: UpdateListingBody,
): Promise<void> => {
  await adminApiWrite(
    transport,
    ADMIN_API_RESOURCES.listings,
    "update",
    listingId,
    body,
  );
};

/** Write the price and description of an existing listing. An omitted price
 *  leaves the stored price alone; a row with no description does not erase
 *  the stored words. */
const updateDetails = async (
  transport: AdminApiTransport,
  listingId: number,
  row: EtsySnapshotRow,
  price: number | null,
): Promise<void> => {
  const body: UpdateListingBody = {
    ...(row.description === "" ? {} : { description: row.description }),
    ...(price === null ? {} : { unit_price: price }),
  };
  if (body.description === undefined && body.unit_price === undefined) return;
  await updateListing(transport, listingId, body);
};

/** Mirror one row's images and answer the row report. */
const mirrorRow = async (
  row: EtsySnapshotRow,
  choice: ImportableChoice,
  facts: Omit<RowFacts, "errors" | "images"> & { readonly listingId: number },
  options: ImportOptions,
  site: RowSite,
): Promise<RowReport> => {
  const mirrored = await mirrorImages(
    {
      listingId: facts.listingId,
      request: site.request,
      row,
      transport: site.transport,
    },
    site.images,
    options.imageLimit,
  );
  return resultRow(row, choice, {
    ...facts,
    errors: mirrored.errors,
    images: mirrored.report,
  });
};

/** One row's decided work. */
type RowRun = {
  readonly row: EtsySnapshotRow;
  readonly choice: ImportableChoice;
  readonly price: number | null;
  readonly options: ImportOptions;
  readonly site: RowSite;
};

/** Create a new listing, link it to Etsy, then mirror its images. */
const createRow = async (run: RowRun): Promise<RowReport> => {
  const { choice, options, price, row, site } = run;
  const created = await attempt(() =>
    adminApiWrite(
      site.transport,
      ADMIN_API_RESOURCES.listings,
      "create",
      undefined,
      listingBody(row, price),
    ),
  );
  if ("error" in created) return errorRow(row, created.error);
  const listingId = created.value.listing.id;
  const status = priceStatusOf(price);
  const linkError = await linkRow(site, listingId, row.id);
  if (linkError !== null) {
    return resultRow(row, choice, {
      action: "created",
      errors: [linkError],
      images: emptyImageReport(),
      listingId,
      price: status,
    });
  }
  return mirrorRow(
    row,
    choice,
    { action: "created", listingId, price: status },
    options,
    site,
  );
};

/** Link or update an existing listing, then mirror its images. */
const updateRow = async (
  run: RowRun & { choice: Exclude<ImportableChoice, { kind: "create" }> },
): Promise<RowReport> => {
  const listingId = run.choice.listing.id;
  const linkError =
    run.choice.kind === "linked"
      ? null
      : await linkRow(run.site, listingId, run.row.id);
  if (linkError !== null) return errorRow(run.row, linkError);
  const details = await attempt(() =>
    updateDetails(run.site.transport, listingId, run.row, run.price),
  );
  if ("error" in details) {
    return resultRow(run.row, run.choice, {
      action: "error",
      errors: [details.error],
      images: emptyImageReport(),
      listingId,
      price: "pending",
    });
  }
  return mirrorRow(
    run.row,
    run.choice,
    {
      action: run.choice.kind === "linked" ? "updated" : "linked",
      listingId,
      price: priceStatusOf(run.price),
    },
    run.options,
    run.site,
  );
};

const rowChoice = (
  row: EtsySnapshotRow,
  options: ImportOptions,
  site: Pick<RowSite, "links" | "listings">,
): ImportableChoice | string => {
  const link = site.links.get(row.id);
  if (link !== undefined && link.linkType !== "listing") {
    return `The Etsy link for ${row.id} points at a ${link.linkType}.`;
  }
  const choice = chooseListing({
    fuzzy: options.fuzzy,
    linkedId: link?.linkId ?? null,
    listings: site.listings,
    manualId: options.links.get(row.id) ?? null,
    minScore: options.minScore,
    title: row.title,
  });
  return isImportable(choice) ? choice : choiceError(choice);
};

type RowDecision = {
  readonly row: EtsySnapshotRow;
  readonly choice: ImportableChoice | string;
};

const importRow = async (
  { row, choice }: RowDecision,
  options: ImportOptions,
  site: RowSite,
  conflicts: ReadonlyMap<number, string>,
): Promise<RowReport> => {
  if (typeof choice === "string") return errorRow(row, choice);
  const conflict =
    choice.kind === "create" ? undefined : conflicts.get(choice.listing.id);
  if (conflict !== undefined) return errorRow(row, conflict);
  const price = priceOf(row, options.currency);
  if (options.plan) return planReport(row, choice, price);
  const run = { choice, options, price, row, site };
  return choice.kind === "create"
    ? createRow(run)
    : updateRow({ ...run, choice });
};

const claimErrors = (
  decisions: readonly RowDecision[],
  links: ReadonlyMap<string, SiteLink>,
): ReadonlyMap<number, string> => {
  const stored = [...links].flatMap(([etsyId, link]) =>
    link.linkType === "listing" ? [{ etsyId, listingId: link.linkId }] : [],
  );
  const planned = decisions.flatMap(({ row, choice }) =>
    typeof choice === "string" || choice.kind === "create"
      ? []
      : [{ etsyId: row.id, listingId: choice.listing.id }],
  );
  const byListing = Map.groupBy(
    [...stored, ...planned],
    (claim) => claim.listingId,
  );
  return new Map(
    [...byListing].flatMap(([listingId, claims]) => {
      const ids = [...new Set(claims.map((claim) => claim.etsyId))];
      return ids.length > 1
        ? [[listingId, listingClaimConflict(listingId, ids)] as const]
        : [];
    }),
  );
};

/** The site and network handles one import uses. */
export type ImportDeps = {
  readonly fetch: typeof fetch;
  readonly options: ImportOptions;
  readonly rows: readonly EtsySnapshotRow[];
  readonly transport: AdminApiTransport;
};

/** Run one import over the whole snapshot. A preflight fault stops every
 *  write. A row fault is recorded and the other rows continue. */
export const runImport = async ({
  fetch,
  options,
  rows,
  transport,
}: ImportDeps): Promise<ImportReport> => {
  const catalog = await siteListings(transport);
  const currency = resolveCurrency(catalog.currency, options.currency);
  const existingSource = await etsySourceOrNull(transport);
  const links = await sourceLinks(transport, existingSource);
  const loaded = await siteImages(transport);
  const source = options.plan
    ? existingSource
    : (existingSource ?? (await createEtsySource(transport)));
  const site: RowSite = {
    images: loaded.images,
    links,
    listings: catalog.listings,
    request: fetch,
    source,
    transport,
  };
  const siteOptions = {
    ...options,
    currency,
    imageLimit: loaded.error === null ? options.imageLimit : 0,
  };
  const decisions = rows.map((row) => ({
    choice: rowChoice(row, siteOptions, site),
    row,
  }));
  const conflicts = claimErrors(decisions, links);
  const reports: RowReport[] = [];
  for (const decision of decisions) {
    // single-assignment-ignore: The reports accumulate in row order.
    reports.push(await importRow(decision, siteOptions, site, conflicts));
  }
  return {
    imageError: loaded.error,
    plan: options.plan,
    rows: reports,
    source: ETSY_SOURCE_NAME,
    summary: summarize(reports),
  };
};
