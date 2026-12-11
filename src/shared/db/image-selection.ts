import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { setImagesForItem } from "#db/images.ts";
import { sql } from "#db/sql.ts";
import { unique } from "#fp";
import {
  type ItemLinkTarget,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

export const imageTargetExistsOn = async (
  tx: TxScope,
  target: ItemLinkTarget,
) =>
  (
    await tx.execute(
      sql`SELECT 1 WHERE ${itemLinkTargets.existsSql(target.kind, target.id)}`,
    )
  ).rows.length > 0;

/** Check both sides on the transaction that replaces the ordered selection. */
export const chooseItemImages = (
  target: ItemLinkTarget,
  imageIds: readonly number[],
): Promise<Result<number[], "notFound" | "unavailable">> =>
  withTransaction(async (tx) => {
    if (!(await imageTargetExistsOn(tx, target)))
      return errorResult("notFound");
    const ids = unique([...imageIds]);
    const [row] = resultRows<{ total: number }>(
      await tx.execute(
        sql`SELECT count(id) AS total FROM images
           WHERE delete_pending = 0 AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      ),
    );
    if (requireValue(row, "The image count is missing").total !== ids.length)
      return errorResult("unavailable");
    await setImagesForItem({
      imageIds: ids,
      itemId: target.id,
      itemType: target.kind,
      transaction: tx,
    });
    return okResult(ids);
  });
