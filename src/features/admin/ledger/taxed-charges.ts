import { executeBatch } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { t } from "#i18n";
import type { FormParams } from "#shared/form-data.ts";
import { nowIso } from "#shared/now.ts";
import {
  addedTaxedChargeStatements,
  type TaxedCharge,
  type TaxedChargeRefusal,
  type TaxedOrder,
  taxedChargeRevision,
} from "#shared/tax/charges.ts";
import { onTaxConflict } from "#shared/tax/store.ts";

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

/** Wait for the work, then answer null: nothing refused it. */
export const nothingRefused = async (work: Promise<unknown>): Promise<null> => {
  await work;
  return null;
};

/** Set a taxed charge to `gross` through a new tax revision, with the `extra`
 * writes in the same batch. The answer is null when the change saved, or the
 * reason it did not. */
export const saveTaxedCharge = async (
  charge: TaxedCharge,
  gross: number,
  form: FormParams,
  extra: SqlStatement[],
): Promise<TaxedChargeRefusal | null> => {
  const statements = await taxedChargeRevision(
    charge,
    gross,
    // A form without the field fails the fence, as an out-of-date page does.
    form.getOptionalInt(TAX_REVISION_FIELD) ?? -1,
    nowIso(),
  );
  if (statements === "refunded") return statements;
  return savedOrChanged([...statements, ...extra]);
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
