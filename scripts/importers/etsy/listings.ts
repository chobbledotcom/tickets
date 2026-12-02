/** One Etsy snapshot row to one Tickets listing, and the run that walks the
 *  whole snapshot.
 *
 *  A row either links to a listing the site already has or creates a hidden
 *  one. The Etsy id is the durable link. An existing listing takes its price
 *  and description; it keeps its name, visibility and links.
 */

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
  createRecordId,
  ETSY_SOURCE_NAME,
  ETSY_URL_PATTERN,
  etsySourceMatches,
  oneEtsySource,
  requiredEtsySource,
  resolveCurrency,
  type SiteImage,
  type SiteLink,
  type SiteSource,
  siteImages,
  siteListings,
  siteSources,
  sourceLinks,
} from "#scripts/importers/etsy/site.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";
import {
  AdminApiError,
  type AdminApiTransport,
  adminApiChildCreate,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { toMinorUnits } from "#shared/currency.ts";
import { errorMessage } from "#shared/error-message.ts";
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

/** Run one write and answer its value, or the fault that stopped it. */
type Attempted<T> = { readonly value: T } | { readonly error: string };

const attempt = <T>(run: () => Promise<T>): Promise<Attempted<T>> =>
  run().then(
    (value) => ({ value }),
    (error: unknown) => ({ error: errorMessage(error) }),
  );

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
      { external_id: etsyId, link_id: listingId, link_type: "listing" },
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
    createRecordId(
      site.transport,
      ADMIN_API_RESOURCES.listings,
      listingBody(row, price),
      "listing",
    ),
  );
  if ("error" in created) return errorRow(row, created.error);
  const listingId = created.value;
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
const updateRow = async (run: RowRun): Promise<RowReport> => {
  if (run.choice.kind === "create") {
    throw new Error("The create choice reached the update step.");
  }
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

/** Import one snapshot row. */
export const importRow = async (
  row: EtsySnapshotRow,
  options: ImportOptions,
  site: RowSite,
): Promise<RowReport> => {
  const link = site.links.get(row.id);
  if (link !== undefined && link.linkType !== "listing") {
    return errorRow(
      row,
      `The Etsy link for ${row.id} points at a ${link.linkType}.`,
    );
  }
  const choice = chooseListing({
    fuzzy: options.fuzzy,
    linkedId: link?.linkId ?? null,
    listings: site.listings,
    manualId: options.links.get(row.id) ?? null,
    minScore: options.minScore,
    title: row.title,
  });
  if (!isImportable(choice)) return errorRow(row, choiceError(choice));
  const price = priceOf(row, options.currency);
  if (options.plan) return planReport(row, choice, price);
  const runRow = choice.kind === "create" ? createRow : updateRow;
  return await runRow({ choice, options, price, row, site });
};

/** Read the image library. Image storage is optional, so a site without it
 *  still imports listings. */
const loadImages = async (
  transport: AdminApiTransport,
): Promise<{ readonly error: string | null; readonly images: SiteImage[] }> => {
  try {
    return { error: null, images: await siteImages(transport) };
  } catch (error) {
    if (
      error instanceof AdminApiError &&
      (error.status === 403 || error.status === 404)
    ) {
      return {
        error:
          "The site does not serve the image library. Images were skipped.",
        images: [],
      };
    }
    throw error;
  }
};

/** The one Etsy source, created in a real run when it is absent. */
const etsySource = async (
  transport: AdminApiTransport,
  plan: boolean,
): Promise<SiteSource | null> => {
  const source = oneEtsySource(etsySourceMatches(await siteSources(transport)));
  if (source !== null) return source;
  if (plan) return null;
  const { source: created } = await adminApiWrite(
    transport,
    ADMIN_API_RESOURCES["external-sources"],
    "create",
    undefined,
    { name: ETSY_SOURCE_NAME, url_pattern: ETSY_URL_PATTERN },
  );
  return {
    id: created.id,
    name: created.name,
    urlPattern: created.url_pattern,
  };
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
  const siteOptions = { ...options, currency };
  const source = await etsySource(transport, options.plan);
  const links = await sourceLinks(transport, source);
  const loaded = await loadImages(transport);
  const reports: RowReport[] = [];
  for (const row of rows) {
    // single-assignment-ignore: The reports accumulate in row order.
    reports.push(
      await importRow(row, siteOptions, {
        images: loaded.images,
        links,
        listings: catalog.listings,
        request: fetch,
        source,
        transport,
      }),
    );
  }
  return {
    imageError: loaded.error,
    plan: options.plan,
    rows: reports,
    source: ETSY_SOURCE_NAME,
    summary: summarize(reports),
  };
};
