/** The JSON report of one Etsy import.
 *
 *  The report is the command's stdout. It says what each Etsy listing became,
 *  which listing it received, and every fault that needs the operator.
 */

import { sumOf } from "#fp";
import { errorMessage } from "#shared/error-message.ts";

/** Keep an item fault in the report so other items can continue. */
export const attempt = async <T>(
  run: () => Promise<T>,
): Promise<{ value: T } | { error: string }> => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: errorMessage(error) };
  }
};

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
  readonly errors: readonly string[];
  readonly etsyId: string;
  readonly images: RowImageReport;
  readonly listingId: number | null;
  readonly price: "pending" | "updated";
  readonly score: number | null;
  readonly title: string;
  readonly via: "create" | "exact" | "fuzzy" | "link" | "manual" | null;
};

export type ImportSummary = {
  readonly created: number;
  readonly errors: number;
  readonly imageFailures: number;
  readonly imagesCreated: number;
  readonly linked: number;
  readonly pricePending: number;
  readonly updated: number;
  readonly wouldCreate: number;
};

export type ImportReport = {
  readonly imageError: string | null;
  readonly plan: boolean;
  readonly rows: readonly RowReport[];
  readonly source: string;
  readonly summary: ImportSummary;
};

const countAction = (rows: readonly RowReport[], action: RowAction): number =>
  rows.filter((row) => row.action === action).length;

/** The report's counts, from its rows alone. */
export const summarize = (rows: readonly RowReport[]): ImportSummary => ({
  created: countAction(rows, "created"),
  errors: rows.filter((row) => row.errors.length > 0).length,
  imageFailures: sumOf((row: RowReport) => row.images.failed)(rows),
  imagesCreated: sumOf((row: RowReport) => row.images.created)(rows),
  linked: countAction(rows, "linked"),
  pricePending: rows.filter((row) => row.price === "pending").length,
  updated: countAction(rows, "updated"),
  wouldCreate: countAction(rows, "would-create"),
});

/** Print one command report and answer its exit code. */
export const printReport = (report: unknown, errors = 0): number => {
  console.log(JSON.stringify(report, null, 2));
  return errors > 0 ? 1 : 0;
};
