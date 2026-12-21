import { hmacHashSync } from "#crypto/hashing.ts";
import type { TxScope } from "#db/client.ts";
import { queryOneOn } from "#db/on-tx.ts";
import { recordsOf, rowValuesOf } from "#db/record-table.ts";
import { UpdatedRowMissingError } from "#db/row-write.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import { TransactionConflictError } from "#db/transaction-error.ts";
import { t } from "#i18n";
import { staleEditMessage } from "#shared/flash-context.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import { resolveListingDate } from "#shared/listing-defaults.ts";
import { writeRequestField } from "#shared/request-context.ts";

const editValues = (table: TableHandle<TableWithId>, row: object): object => {
  // Only a move can change a question's position. The edit page omits it.
  if (table.name === "questions" && "sortOrder" in row) {
    const { sortOrder: _position, ...question } = row;
    return question;
  }
  return table.name === "listings" ? resolveListingDate(row) : row;
};

/** Use the table order, not the order of keys or computed fields on a page. */
const rowMark = (table: TableHandle<TableWithId>, row: object): string => {
  const values = rowValuesOf(table, editValues(table, row));
  return hmacHashSync(JSON.stringify([table.name, values]));
};

/** A rejected draft still describes the row that the operator first saw. */
export const reviewEdit = (
  action: string,
  table: TableHandle<TableWithId>,
  row: object,
): void => {
  const draft = getSavedFormData();
  const original = draft
    ? (draft.get("reviewedItem") ?? "")
    : rowMark(table, row);
  writeRequestField("reviewedEdit", { action, original });
};

type EditCheck = (tx: TxScope, id: number) => Promise<void>;

export const checkReviewedEdit = (
  table: TableHandle<TableWithId>,
  original: string | null | undefined,
  check: EditCheck | undefined,
): EditCheck | undefined => {
  if (original === undefined) return check;
  return async (tx, id) => {
    const row = await queryOneOn(recordsOf(table).byId(id).everyColumn(), tx);
    if (!row) throw new UpdatedRowMissingError(`No row ${id} to update`);
    if (rowMark(table, row) !== original) {
      throw new TransactionConflictError(
        staleEditMessage(t("error.item_changed")),
      );
    }
    await check?.(tx, id);
  };
};
