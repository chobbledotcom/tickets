import { type TxScope, withTransaction } from "#db/client.ts";
import { setImagesForItem } from "#db/images.ts";
import { existsOn, records } from "#db/record-table.ts";
import { among, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { txIdSet } from "#db/transaction.ts";
import { unique } from "#fp";
import {
  type ItemLinkTarget,
  itemLinkTables,
} from "#shared/item-links/target.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

export const imageTargetExistsOn = (tx: TxScope, target: ItemLinkTarget) =>
  existsOn(tx, records[itemLinkTables[target.kind]].byId(target.id));

const availableImageIds = (ids: readonly number[]) =>
  from(tables.images)
    .where((image) => [equal(image.deletePending, 0), among(image.id, ids)])
    .pick("id");

/** Check both sides on the transaction that replaces the ordered selection. */
export const chooseItemImages = (
  target: ItemLinkTarget,
  imageIds: readonly number[],
): Promise<Result<number[], "notFound" | "unavailable">> =>
  withTransaction(async (tx) => {
    if (!(await imageTargetExistsOn(tx, target)))
      return errorResult("notFound");
    const ids = unique([...imageIds]);
    const found = await txIdSet(tx, ids, availableImageIds);
    if (found.size !== ids.length) return errorResult("unavailable");
    await setImagesForItem({
      imageIds: ids,
      itemId: target.id,
      itemType: target.kind,
      transaction: tx,
    });
    return okResult(ids);
  });
