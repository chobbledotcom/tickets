/** The JSON report of one Etsy import.
 *
 *  The report is the command's stdout. It says what each Etsy listing became,
 *  which listing it received, and every fault that needs the operator.
 */

import { sumOf } from "#fp";

export type RowAction =
  | "created"
  | "error"
  | "linked"
  | "updated"
  | "would-create"
  | "would-link"
  | "would-update";

export type RowImageReport = {
  readonly created: number;
  readonly failed: number;
  readonly linked: number;
  readonly skipped: number;
};

/** An image report with no images yet. */
/* jscpd:ignore-start -- static data, not code */
const EMPTY_IMAGE_REPORT: RowImageReport = {
  created: 0,
  failed: 0,
  linked: 0,
  skipped: 0,
};
/* jscpd:ignore-end */

export const emptyImageReport = (): RowImageReport => ({
  ...EMPTY_IMAGE_REPORT,
});

export type RowReport = {
  readonly action: RowAction;
  readonly categories: readonly string[];
  readonly errors: readonly string[];
  readonly etsyId: string;
  readonly images: RowImageReport;
  readonly listingId: number | null;
  readonly price: "pending" | "updated";
  readonly score: number | null;
  readonly shopSections: readonly string[];
  readonly title: string;
  readonly via: "create" | "exact" | "fuzzy" | "link" | "manual" | null;
};

/* jscpd:ignore-start -- static count shape, not code */
export type ImportSummary = {
  readonly categoriesCreated: number;
  readonly created: number;
  readonly errors: number;
  readonly imageFailures: number;
  readonly imagesCreated: number;
  readonly linked: number;
  readonly pricePending: number;
  readonly updated: number;
  readonly wouldCreate: number;
};
/* jscpd:ignore-end */

export type ImportReport = {
  readonly imageError: string | null;
  readonly plan: boolean;
  readonly rows: readonly RowReport[];
  readonly source: string;
  readonly summary: ImportSummary;
};

const countAction = (rows: readonly RowReport[], action: RowAction): number =>
  rows.filter((row) => row.action === action).length;

/** The report's counts, from its rows alone, plus the categories the run
 *  created. A plan creates none. */
export const summarize = (
  rows: readonly RowReport[],
  categoriesCreated = 0,
): ImportSummary => ({
  categoriesCreated,
  created: countAction(rows, "created"),
  errors: rows.filter((row) => row.errors.length > 0).length,
  imageFailures: sumOf((row: RowReport) => row.images.failed)(rows),
  imagesCreated: sumOf((row: RowReport) => row.images.created)(rows),
  linked: countAction(rows, "linked"),
  pricePending: rows.filter((row) => row.price === "pending").length,
  updated: countAction(rows, "updated"),
  wouldCreate: countAction(rows, "would-create"),
});
