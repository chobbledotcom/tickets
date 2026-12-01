/** Every link table checks that its targets exist inside the write
 *  transaction. A record deleted between the form parse and the write then
 *  cannot leave a link to nothing. */

import type { TxScope } from "#db/client.ts";
import { txIdSetInTable } from "#db/transaction.ts";
import { requiredMapValue, unique } from "#fp";
import {
  type ItemLinkTarget,
  itemLinkTables,
  itemLinkTargets,
} from "#shared/item-links/target.ts";

/** The links a write submits that name no stored record of their kind. */
export const missingItemLinkTargets = async (
  tx: TxScope,
  targets: readonly ItemLinkTarget[],
): Promise<ItemLinkTarget[]> => {
  const kinds = unique(targets.map((target) => target.kind));
  const found = new Map(
    await Promise.all(
      kinds.map(async (kind) => {
        const ids = targets
          .filter((target) => target.kind === kind)
          .map((target) => target.id);
        const present = await txIdSetInTable(itemLinkTables[kind])(tx, ids);
        return [kind, present] as const;
      }),
    ),
  );
  return targets.filter(
    (target) => !requiredMapValue(found, target.kind).has(target.id),
  );
};

/** The message a write answers when a submitted link names no record. */
export const missingItemLinkTargetsMessage = (
  missing: readonly ItemLinkTarget[],
): string =>
  `items must name existing records: ${missing
    .map(itemLinkTargets.key)
    .join(", ")}`;
