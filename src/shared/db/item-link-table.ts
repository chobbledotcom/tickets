/** One table that links an owned record to records the shared item-link
 *  vocabulary names. The image library and reviews differ only in the owner
 *  column, so they share the link, clear, and replace steps. */

import { targetRowsRemoval } from "#db/child-rows.ts";
import { type TxScope, useTransaction } from "#db/client.ts";
import { recordsOf } from "#db/record-table.ts";
import {
  among,
  and,
  type Condition,
  equal,
  named,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { TableHandle, TableName, TableWithId } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteWhere, insertInto } from "#db/write.ts";
import {
  type ItemLinkTarget,
  itemLinkTargets,
} from "#shared/item-links/target.ts";

/** Build the statements of one replace step for its unique targets. */
type LinkStatements = (
  ownerId: number,
  uniqueTargets: readonly ItemLinkTarget[],
  tx: TxScope,
) => readonly SqlStatement[] | Promise<readonly SqlStatement[]>;

/** The links one owner or many owners hold, in item order. The caller picks
 *  the columns. */
export const itemLinksOfOwner = <Name extends TableName>(
  table: TableHandle<Name>,
  ownerTable: TableHandle<TableWithId>,
  ownerIds: number | readonly number[],
) => {
  const ownerColumn = `${ownerTable.singular}_id`;
  const owner = named<number>(`${table.singular}.${ownerColumn}`);
  return from(table)
    .where(() =>
      typeof ownerIds === "number"
        ? equal(owner, ownerIds)
        : among(owner, ownerIds),
    )
    .orderBy(() => [
      named<string>(`${table.singular}.item_type`),
      named<number>(`${table.singular}.item_id`),
    ]);
};

/** One replace step for an owner's links. */
export type ItemLinkReplace = (
  ownerId: number,
  targets: readonly ItemLinkTarget[],
  transaction?: TxScope,
) => Promise<void>;

/** One replace step that builds its own statements. */
export type ItemLinkReplaceWith = (
  ownerId: number,
  targets: readonly ItemLinkTarget[],
  transaction: TxScope | undefined,
  statements: LinkStatements,
) => Promise<void>;

/** The link steps one table shares with its owner reads and writes. */
export type ItemLinkTable = {
  /** Delete every link that points at one record. */
  clearForItemStatement: (target: ItemLinkTarget) => SqlStatement;
  clearStatement: (ownerId: number) => SqlStatement;
  linkStatement: (
    ownerId: number,
    target: ItemLinkTarget,
    extra?: Readonly<Record<string, number>>,
  ) => SqlStatement;
  replace: ItemLinkReplace;
  replaceWith: ItemLinkReplaceWith;
};

export const defineItemLinkTable = <
  Table extends TableName,
  Owner extends TableWithId,
>(
  table: TableHandle<Table>,
  ownerTable: TableHandle<Owner>,
  ownerAvailable: (ownerId: number) => Condition = (ownerId) =>
    recordsOf(ownerTable).byId(ownerId).exists(),
): ItemLinkTable => {
  const ownerColumn = `${ownerTable.singular}_id`;
  const ownerField = `${ownerTable.singular}Id`;

  const clearStatement = (ownerId: number): SqlStatement =>
    deleteWhere(
      table,
      equal(named<number>(`${table.name}.${ownerColumn}`), ownerId),
    );

  const linkStatement = (
    ownerId: number,
    target: ItemLinkTarget,
    extra: Readonly<Record<string, number>> = {},
  ): SqlStatement =>
    insertInto(
      table,
      {
        [ownerField]: ownerId,
        itemId: target.id,
        itemType: target.kind,
        ...extra,
      } as never,
      {
        or: "IGNORE",
        when: and(
          ownerAvailable(ownerId),
          wholeCondition(itemLinkTargets.existsSql(target.kind, target.id)),
        ),
      },
    );

  const replaceWith: ItemLinkReplaceWith = (
    ownerId,
    targets,
    transaction,
    statements,
  ): Promise<void> => {
    const uniqueTargets = itemLinkTargets.unique(targets);
    return useTransaction(transaction, async (tx) => {
      await tx.batch(await statements(ownerId, uniqueTargets, tx));
    });
  };

  const replace: ItemLinkReplace = (
    ownerId,
    targets,
    transaction,
  ): Promise<void> =>
    replaceWith(ownerId, targets, transaction, (id, uniqueTargets) => [
      clearStatement(id),
      ...uniqueTargets.map((target) => linkStatement(id, target)),
    ]);

  return {
    clearForItemStatement: targetRowsRemoval(table, itemLinkTargets),
    clearStatement,
    linkStatement,
    replace,
    replaceWith,
  };
};
