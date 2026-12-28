/**
 * Attributes: reusable multiple-choice metadata that a record can select.
 *
 * Attributes do not participate in booking. A record stores selected option
 * ids only. Display code resolves those ids back to ordered attribute groups.
 * The scope of an attribute names the kinds of record that can select it.
 */

import {
  inOneBatch,
  removalWithChildren,
  targetRowsRemoval,
} from "#db/child-rows.ts";
import { choicePart } from "#db/choice-part.ts";
import { executeBatch, queryIdColumn, type TxScope } from "#db/client.ts";
import { projectPageRows, readPart } from "#db/fill-together.ts";
import { linkTableSide } from "#db/link-table.ts";
import { listWithChildOrders } from "#db/ordered-collection.ts";
import { readRows } from "#db/read.ts";
import { existsOn } from "#db/record-table.ts";
import { onReplicaAndPrimary } from "#db/replica-or-primary.ts";
import {
  among,
  type Expr,
  equal,
  equalIf,
  given,
  hasIdsToRead,
  type IdFilter,
  idAmong,
  not,
} from "#db/select/expression.ts";
import { from, via } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { refuseTheWriteOn, txIdSet } from "#db/transaction.ts";
import { deleteFrom } from "#db/write.ts";
import { mapFields, mapNotNullish, unique } from "#fp";
import { mapGroupedRows, mapMapValues } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type AttributeScope,
  type AttributeTargetKind,
  attributeTargets,
  kindsOfferedBy,
  scopesOffering,
} from "./target.ts";

export type Attribute = DecodedRowOf<"attributes">;

export type AttributeOption = DecodedRowOf<"attribute_options">;

export type AttributeWithOptions = Attribute & {
  options: AttributeOption[];
};

export type ListingAttributesById = Map<number, AttributeWithOptions[]>;

export const { children: attributeOptionsOrder, list: attributesOrder } =
  listWithChildOrders("attributes", "attribute_options", "attribute_id");

const attributeOptionsFor = (entityType: AttributeTargetKind) =>
  linkTableSide(tables.attribute_option_links, "entityId", "optionId", {
    pinned: { entityType },
  });

/** The options that listings selected. */
export const listingAttributeOptions = attributeOptionsFor("listing");

/** The link-table side of every attribute target kind. */
export const ATTRIBUTE_OPTION_LINKS = {
  listing: listingAttributeOptions,
  stock_item: attributeOptionsFor("stock_item"),
  stock_location: attributeOptionsFor("stock_location"),
} as const;

/** The delete of every option link of one record. The delete of the record
 * runs it in the same batch. */
export const clearAttributeLinksStatement = targetRowsRemoval(
  tables.attribute_option_links,
  attributeTargets,
);

/** The columns of an attribute and of one of its options. */
const joinedAttributeColumns = (
  attribute: Node<"attributes">,
  option: {
    readonly attributeId: Expr<number | null>;
    readonly id: Expr<number | null>;
    readonly sortOrder: Expr<number | null>;
    readonly text: Expr<string | null>;
  },
) => ({
  attribute_id: attribute.id,
  attribute_name: attribute.name,
  attribute_scope: attribute.scope,
  attribute_sort_order: attribute.sortOrder,
  option_attribute_id: option.attributeId,
  option_id: option.id,
  option_sort_order: option.sortOrder,
  option_text: option.text,
});

type JoinedAttributeRow = {
  attribute_id: number;
  attribute_name: string;
  attribute_scope: AttributeScope;
  attribute_sort_order: number;
  option_attribute_id: number | null;
  option_id: number | null;
  option_sort_order: number | null;
  option_text: string | null;
};

const rowOption = (row: JoinedAttributeRow): AttributeOption | null =>
  row.option_id === null
    ? null
    : {
        attributeId: requireValue(
          row.option_attribute_id,
          "Attribute option parent missing",
        ),
        id: row.option_id,
        sortOrder: requireValue(
          row.option_sort_order,
          "Attribute option sort order missing",
        ),
        text: requireValue(row.option_text, "Attribute option text missing"),
      };

const attributeFromRow = (row: JoinedAttributeRow): Attribute =>
  mapFields(row, {
    id: "attribute_id",
    name: "attribute_name",
    scope: "attribute_scope",
    sortOrder: "attribute_sort_order",
  });

const groupAttributeRows = (
  rows: readonly JoinedAttributeRow[],
): AttributeWithOptions[] =>
  mapGroupedRows(
    rows,
    (row) => row.attribute_id,
    (_id, first, groupRows) => ({
      ...attributeFromRow(first),
      options: mapNotNullish(rowOption)(groupRows),
    }),
  );

const attributeJoinedSql = (id?: number, kind?: AttributeTargetKind) =>
  from(tables.attributes, {
    option: via(tables.attribute_options, "attribute").optional(),
  })
    .where((attr) => [
      equalIf(attr.id, id),
      given(kind, (target) => among(attr.scope, scopesOffering(target))),
    ])
    .orderBy((attr) => [
      attr.sortOrder,
      attr.id,
      attr.option.sortOrder,
      attr.option.id,
    ])
    .select((attr) => joinedAttributeColumns(attr, attr.option));

export const getAllAttributesWithOptions = async (): Promise<
  AttributeWithOptions[]
> => groupAttributeRows(await readRows(attributeJoinedSql()));

const attributeFromRows = (
  rows: JoinedAttributeRow[],
): AttributeWithOptions | null => groupAttributeRows(rows)[0] ?? null;

/** One attribute with its options. A write sequence creates an attribute and
 * then its first option. The primary version cannot miss the row that the
 * create just made. */
export const {
  onPrimary: getAttributeWithOptionsOnPrimary,
  onReplica: getAttributeWithOptions,
  part: attributeWithOptionsPart,
} = onReplicaAndPrimary(attributeJoinedSql, attributeFromRows);

/** The attribute catalog one kind can select, as a page part for shared
 * batches. */
export const selectableAttributesPart = (kind: AttributeTargetKind) =>
  projectPageRows(attributeJoinedSql(undefined, kind), groupAttributeRows);

/** Each record can select options only within its own scope. */
export const attributeChoicesPart = (kind: AttributeTargetKind, id: number) =>
  choicePart({
    options: selectableAttributesPart(kind),
    selected: ATTRIBUTE_OPTION_LINKS[kind].idsPart(id),
  });

export const getAttributeIdsOrdered = async (): Promise<number[]> =>
  queryIdColumn(from(tables.attributes).sortedBy("sortOrder", "id").pick("id"));

/** The read of the options among `ids` that one kind of record can select.
 * The scope of the attribute must offer the option to that kind. The query
 * names only the given ids. */
const selectableOptionIds =
  (kind: AttributeTargetKind) =>
  (ids: readonly number[]): SqlStatement =>
    from(tables.attribute_options, { attribute: {} })
      .where((option) => [
        among(option.id, ids),
        among(option.attribute.scope, scopesOffering(kind)),
      ])
      .select((option) => ({ id: option.id }));

/** The submitted option ids, split by whether one kind of record can select
 * them. `selectable` keeps the submitted order and duplicates. `unselectable`
 * names each other id once. The read shares the transaction of the write, so
 * a delete or a scope change cannot leave an invalid link. */
export const splitOptionIds = async (
  tx: TxScope,
  kind: AttributeTargetKind,
  submitted: readonly number[],
): Promise<{ selectable: number[]; unselectable: number[] }> => {
  const uniqueIds = unique([...submitted]);
  const found = await txIdSet(tx, uniqueIds, selectableOptionIds(kind));
  return {
    selectable: submitted.filter((id) => found.has(id)),
    unselectable: uniqueIds.filter((id) => !found.has(id)),
  };
};

/** Validate and replace the selected options of one record inside an open
 *  transaction. Refuses when any submitted id is missing or out of scope. */
export const saveEntityAttributeOptionsTx = async (
  tx: TxScope,
  kind: AttributeTargetKind,
  entityId: number,
  optionIds: readonly number[],
  refusalMessage: string,
): Promise<void> => {
  const { unselectable } = await splitOptionIds(tx, kind, optionIds);
  refuseTheWriteOn(unselectable.length === 0 ? null : refusalMessage);
  await ATTRIBUTE_OPTION_LINKS[kind].setIdsTx(tx, entityId, optionIds);
};

/** Whether a record selected an option of the attribute, and the scope does
 *  not offer the attribute to that kind of record. The read goes through the
 *  open transaction that will write the scope. */
export const scopeLeavesLinksBehind = (
  tx: TxScope,
  attributeId: number,
  scope: AttributeScope,
): Promise<boolean> =>
  existsOn(
    tx,
    from(tables.attribute_option_links, { option: {} }).where((link) => [
      equal(link.option.attributeId, attributeId),
      not(among(link.entityType, kindsOfferedBy(scope))),
    ]),
  );

/** The deletes that remove attribute options with their links. */
const optionRemoval = removalWithChildren(tables.attribute_options, [
  [tables.attribute_option_links, "option_id"],
]);

export const deleteAttributeOption = inOneBatch(optionRemoval);

export const deleteAttribute = (attributeId: number): Promise<void> =>
  executeBatch([
    ...optionRemoval(
      from(tables.attribute_options)
        .where({ attributeId })
        .values((option) => option.id),
    ),
    deleteFrom(tables.attributes).where({ id: attributeId }),
  ]);

const selectedOptionRows = (kind: AttributeTargetKind, entityIds: IdFilter) =>
  from(tables.attribute_option_links, { option: { attribute: {} } })
    .where((link) => [
      equal(link.entityType, kind),
      idAmong(link.entityId, entityIds),
    ])
    .orderBy((link) => [
      link.entityId,
      link.option.attribute.sortOrder,
      link.option.attribute.id,
      link.option.sortOrder,
      link.option.id,
    ])
    .select((link) => ({
      listing_id: link.entityId,
      ...joinedAttributeColumns(link.option.attribute, link.option),
    }));

const attributesByTarget = (
  rows: (JoinedAttributeRow & { listing_id: number })[],
): ListingAttributesById =>
  mapMapValues(
    Map.groupBy(rows, (row) => row.listing_id),
    groupAttributeRows,
  );

/** The attribute selections for the listings on a page. */
export const listingAttributes = (ids: IdFilter) =>
  projectPageRows(
    hasIdsToRead(ids) ? selectedOptionRows("listing", ids) : null,
    attributesByTarget,
  );

/** Selected attributes grouped by record id, as a page part for shared
 * batches. */
export const selectedAttributesPart = (
  kind: AttributeTargetKind,
  entityIds: IdFilter,
) =>
  projectPageRows(
    hasIdsToRead(entityIds) ? selectedOptionRows(kind, entityIds) : null,
    attributesByTarget,
  );

/** Selected attributes grouped by record id for one target kind. */
export const getSelectedAttributesForTargets = (
  kind: AttributeTargetKind,
  entityIds: number[],
): Promise<ListingAttributesById> =>
  readPart(selectedAttributesPart(kind, entityIds));
