import {
  type EntryChange,
  entryStillMatches,
  manualLedgerEntryChange,
} from "#accounting/manual-entries.ts";
import { activityStatement } from "#db/activity-log.ts";
import { executeBatch } from "#db/client.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/forms/data.ts";
import type { Transfer } from "#shared/ledger/types.ts";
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
  changed: "admin.ledger.edit.changed",
  refunded: "admin.ledger.taxed_charge.refunded",
};

export const taxedChargeRefusalMessage = (refusal: TaxedChargeRefusal) =>
  t(REFUSAL_KEYS[refusal]);

/** Wait for the work, then answer null: nothing refused it. */
const nothingRefused = async (work: Promise<unknown>): Promise<null> => {
  await work;
  return null;
};

/** The tax revision carries the difference. An edit also moves the leg's time. */
export const saveTaxedCharge = async (
  charge: TaxedCharge,
  change: EntryChange,
  transfer: Transfer,
  message: string,
): Promise<TaxedChargeRefusal | null> => {
  const statements = await taxedChargeRevision(
    charge,
    change.verb === "deleted" ? 0 : change.amount,
    nowIso(),
  );
  if (statements === "refunded") return statements;
  const claim =
    change.verb === "deleted"
      ? [taxAssessmentGuard(entryStillMatches(transfer))]
      : [
          manualLedgerEntryChange(transfer, {
            ...change,
            amount: transfer.amount,
          }),
          taxAssessmentGuard(sql`changes() = 1`),
        ];
  return savedOrChanged([
    ...statements,
    ...claim,
    await activityStatement({ message }),
  ]);
};

/** Run a guarded tax batch. The answer is null when it saved, or "changed"
 * when a tax guard refused it. */
const savedOrChanged = (
  statements: SqlStatement[],
): Promise<"changed" | null> =>
  onTaxConflict(nothingRefused(executeBatch(statements)), "changed" as const);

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
