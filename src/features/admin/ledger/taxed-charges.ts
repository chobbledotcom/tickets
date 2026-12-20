import {
  manualEntryUnchanged,
  manualLedgerEntryUpdate,
} from "#accounting/manual-entries.ts";
import { executeBatch } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import type { Transfer, TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";
import {
  addedTaxedChargeStatements,
  type TaxedCharge,
  type TaxedChargeRefusal,
  type TaxedOrder,
  taxedChargeRevision,
} from "#shared/tax/charges.ts";
import { onTaxConflict, taxAssessmentGuard } from "#shared/tax/store.ts";

/** The hidden field that carries the tax revision that the page showed. */
export const TAX_REVISION_FIELD = "taxRevision";

/** The add form's choice of the booking order whose tax a new charge joins.
 * A blank value adds no tax. */
export const TAX_ORDER_FIELD = "taxOrder";

const REFUSAL_KEYS: Record<TaxedChargeRefusal, string> = {
  changed: "admin.ledger.taxed_charge.changed",
  refunded: "admin.ledger.taxed_charge.refunded",
};

export const taxedChargeRefusalMessage = (refusal: TaxedChargeRefusal) =>
  t(REFUSAL_KEYS[refusal]);

/** Tax changes carry the difference. Only the date changes on the original leg. */
export const saveTaxedCharge = async (
  charge: TaxedCharge,
  transfer: Transfer,
  edit: Pick<TransferInput, "amount" | "occurredAt"> | null,
): Promise<TaxedChargeRefusal | null> => {
  const statements = await taxedChargeRevision(
    charge,
    edit === null ? 0 : edit.amount,
    charge.record.state.revision,
    nowIso(),
  );
  if (statements === "refunded") return statements;
  const guard = taxAssessmentGuard(manualEntryUnchanged(transfer));
  if (edit === null) return savedOrChanged([guard, ...statements]);
  const update = manualLedgerEntryUpdate(
    transfer,
    transfer.amount,
    edit.occurredAt,
  );
  return savedOrChanged([guard, ...statements, update]);
};

/** Run a guarded tax batch. The answer is null when it saved, or "changed"
 * when a tax guard refused it. */
const savedOrChanged = async (
  statements: SqlStatement[],
): Promise<"changed" | null> => {
  const conflict = await onTaxConflict(
    executeBatch(statements),
    "changed" as const,
  );
  return conflict ?? null;
};

/** Add a taxed charge of `gross` to the order that the form chose from
 * `orders`. The answer is null when it saved, or "changed" when that order is
 * no longer on offer or a tax guard refused the batch. */
export const addTaxedCharge = async (
  orders: readonly TaxedOrder[],
  form: FormParams,
  gross: number,
  occurredAt: string,
  postedBy: string,
): Promise<"changed" | null> => {
  const chosen = form.getString(TAX_ORDER_FIELD);
  const order = orders.find(({ record }) => record.bookingGroup === chosen);
  return order === undefined
    ? "changed"
    : savedOrChanged(
        await addedTaxedChargeStatements(
          order.record,
          gross,
          occurredAt,
          postedBy,
        ),
      );
};
