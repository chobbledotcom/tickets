import type { ListingApiBody } from "#features/catalog-transfer/listing-api-body.ts";
import { sumOf } from "#fp";
import {
  type AdminApiTransport,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { CatalogProduct } from "./product-catalog/parse.ts";
import type { ImportAction, ImportPlan } from "./product-plan.ts";

/** A plan run only says what a real run would write. */
export type ImportMode = "plan" | "run";

export type ImportReport = {
  conflicts: number;
  created: {
    attributes: number;
    groups: number;
    listings: number;
    options: number;
  };
  filesUpdated: number;
  /** The progress lines the run produced, in order. The entrypoint answers
   *  with one JSON document that carries them. */
  lines: string[];
  skipped: number;
  updated: number;
};

export const EMPTY_REPORT: ImportReport = {
  conflicts: 0,
  created: { attributes: 0, groups: 0, listings: 0, options: 0 },
  filesUpdated: 0,
  lines: [],
  skipped: 0,
  updated: 0,
};

/** One progress line on a fresh report, or an empty report for null. The report
 *  is the run's whole stdout, so no line reaches the stream before the run ends. */
export const reportWithLine = (text: string | null): ImportReport =>
  text === null ? EMPTY_REPORT : { ...EMPTY_REPORT, lines: [text.trim()] };

/** Combine reports in order, summing every counter and keeping progress lines. */
export const mergeReports = (
  reports: readonly ImportReport[],
): ImportReport => ({
  conflicts: sumOf((item: ImportReport) => item.conflicts)(reports),
  created: {
    attributes: sumOf((item: ImportReport) => item.created.attributes)(reports),
    groups: sumOf((item: ImportReport) => item.created.groups)(reports),
    listings: sumOf((item: ImportReport) => item.created.listings)(reports),
    options: sumOf((item: ImportReport) => item.created.options)(reports),
  },
  filesUpdated: sumOf((item: ImportReport) => item.filesUpdated)(reports),
  lines: reports.flatMap((item) => item.lines),
  skipped: sumOf((item: ImportReport) => item.skipped)(reports),
  updated: sumOf((item: ImportReport) => item.updated)(reports),
});

/** The listing a real run saved. */
type SavedListing = { listing: { id: number; slug: string } };

/** What one plan action does to the report and to the site. */
type ImportActionRow<A extends ImportAction> = {
  /** Moves the count of the action once it takes effect: a skip at once, a
   *  write only when a real run saves the listing. */
  count: (report: ImportReport) => ImportReport;
  /** The line said before any write, or null to say nothing. */
  line: (
    mode: ImportMode,
    plan: ImportPlan<A>,
    product: CatalogProduct,
  ) => string | null;
  /** The real-run write and the line said after it. Null for a skip. */
  save: {
    done: (product: CatalogProduct, saved: SavedListing) => string;
    write: (
      transport: AdminApiTransport,
      plan: ImportPlan<A>,
      body: ListingApiBody,
    ) => Promise<SavedListing>;
  } | null;
};

/** The verb that opens a create line in each mode. */
export const CREATE_VERB: Readonly<Record<ImportMode, string>> = {
  plan: "would create",
  run: "created",
};

const SKIP_VERB: Readonly<Record<ImportMode, string>> = {
  plan: "would skip",
  run: "skipped",
};

/** A listing write: plan mode names the product's own selection, because a
 *  real run attaches every filter attribute, whether or not the plan has
 *  created their options yet. */
const writeRow = <A extends ImportAction>(
  verb: Readonly<Record<ImportMode, string>>,
  count: (report: ImportReport) => ImportReport,
  write: NonNullable<ImportActionRow<A>["save"]>["write"],
): ImportActionRow<A> => ({
  count,
  line: (mode, _plan, product) =>
    ({
      plan: `${verb.plan} listing ${product.title} (${product.options.length} rental options, ${product.filterAttributes.length} attributes)`,
      run: null,
    })[mode],
  save: {
    done: (product, saved) =>
      `${verb.run} listing ${product.title} -> id ${saved.listing.id}`,
    write,
  },
});

const countConflict = (report: ImportReport): ImportReport => ({
  ...report,
  conflicts: report.conflicts + 1,
});

/** Each plan action, for plan mode and for real runs alike. */
export const IMPORT_ACTIONS: {
  readonly [A in ImportAction]: ImportActionRow<A>;
} = {
  create: writeRow(
    CREATE_VERB,
    (report) => ({
      ...report,
      created: { ...report.created, listings: report.created.listings + 1 },
    }),
    (transport, _plan, body) =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.listings,
        "create",
        undefined,
        body,
      ),
  ),
  "skip-ambiguous": {
    count: countConflict,
    line: (mode, plan, product) =>
      `${SKIP_VERB[mode]} listing ${product.title}: the name matches listings ` +
      `${plan.listingIds.join(" and ")}; rename one on the site and rerun`,
    save: null,
  },
  "skip-conflict": {
    count: countConflict,
    line: (mode, plan, product) =>
      `${SKIP_VERB[mode]} listing ${product.title}: the name matches listing ${plan.listingId}; rerun with --update to overwrite it`,
    save: null,
  },
  "skip-imported": {
    count: (report) => ({ ...report, skipped: report.skipped + 1 }),
    line: (mode, _plan, product) =>
      ({ plan: `already imported: ${product.title}`, run: null })[mode],
    save: null,
  },
  update: writeRow(
    { plan: "would update", run: "updated" },
    (report) => ({ ...report, updated: report.updated + 1 }),
    (transport, plan, body) =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.listings,
        "update",
        plan.listingId,
        body,
      ),
  ),
};
