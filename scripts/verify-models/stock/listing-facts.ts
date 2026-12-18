import type { StockItem } from "#db/stock/items.ts";
import { t } from "#i18n";
import { errorResult, okResult } from "#shared/result.ts";

/** Only available items supply a tracking mode to the relationship model. */
export const linkItemState = (
  row?: Pick<StockItem, "status" | "trackingMode">,
) => {
  if (!row) return "absent";
  if (row.status === "retired") return "retired";
  if (row.status !== "available") {
    throw new Error(`Unexpected item status in the link model: ${row.status}`);
  }
  return row.trackingMode;
};

/** A refusal from another rule is not evidence that a stock link blocked deletion. */
export const linkDeleteResult = (refusal: string | null) => {
  if (refusal === null) return okResult(null);
  if (refusal === t("error.listing_has_stock")) return errorResult("has_stock");
  throw new Error(`Unexpected listing delete refusal: ${refusal}`);
};
