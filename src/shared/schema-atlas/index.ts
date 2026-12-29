// effects: pure
/** Every machine the `/admin/schema` page maps. A new machine joins by
 * deriving one here — the page folds over this list and needs nothing else. */

import { paymentReviewAtlas } from "./payment-review.ts";
import { refundAuthorityAtlas } from "./refund-authority.ts";
import { rowLifecycleAtlas } from "./row-lifecycle.ts";
import { squareLinkEndAtlas } from "./square-link-end.ts";
import { stockAllocationAtlas } from "./stock-allocation.ts";
import { stockItemAtlas } from "./stock-item.ts";
import { stockLocationAtlas } from "./stock-location.ts";
import { sumupRecoveryAtlas } from "./sumup-recovery.ts";
import type { AtlasMachine } from "./types.ts";
import { vatLedgerAtlas } from "./vat-ledger.ts";

export const SCHEMA_ATLAS_MACHINES: readonly AtlasMachine[] = [
  refundAuthorityAtlas,
  paymentReviewAtlas,
  rowLifecycleAtlas,
  squareLinkEndAtlas,
  stockAllocationAtlas,
  stockItemAtlas,
  stockLocationAtlas,
  sumupRecoveryAtlas,
  vatLedgerAtlas,
];
