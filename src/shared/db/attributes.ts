/**
 * Attributes: reusable multiple-choice metadata that a record can select.
 *
 * Attributes do not participate in booking. A record stores selected option
 * ids only. Display code resolves those ids back to ordered attribute groups.
 * The scope of an attribute names the kinds of record that can select it.
 */

import {
  type AttributeScope,
  type AttributeTargetKind,
  attributeTargets,
  kindsOfferedBy,
  scopesOffering,
} from "#db/attributes/target.ts";
import {
  inOneBatch,
  removalWithChildren,
  targetRowsRemoval,
} from "#db/child-rows.ts";
import {
  executeBatch,
  queryAll,
  queryIdColumn,
  type TxScope,
} from "#db/client.ts";
import { linkTableSide } from "#db/link-table.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import { listWithChildOrders } from "#db/ordered-collection.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import { onReplicaAndPrimary } from "#db/replica-or-primary.ts";
import { rowsForIds } from "#db/rows-for-ids.ts";
import { among } from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { txIdSet } from "#db/transaction.ts";
import { deleteFrom } from "#db/write.ts";
import {
  filter,
  groupToMap,
  map,
  reduce,
  requiredMapValue,
  sort,
  unique,
  uniqueBy,
} from "#fp";
import { requireValue } from "#shared/required-value.ts";

export type Attribute = DecodedRowOf<"attributes">;

export type AttributeOption = DecodedRowOf<"attribute_options">;

export type AttributeWithOptions = Attribute & {
  options: AttributeOption[];
};

export type ListingAttributesById = Map<number, AttributeWithOptions[]>;

export const { children: attributeOptionsOrder, list: attributesOrder } =
  listWithChildOrders("attributes", "attribute_options", "attribute_id");

/** The options that listings selected. */
export const listingAttributeOptions = linkTableSide(
  tables.attribute_option_links,
  "entityId",
  "optionId",
  { pinned: { entityType: "listing" } },
);

/** The delete of every option link of one record. The delete of the record
 * runs it in the same batch. */
export const clearAttributeLinksStatement = targetRowsRemoval(
  tables.attribute_option_links,
  attributeTargets,
);

const ATTRIBUTE = tableNode(tables.attributes, "attribute");
const OPTION = tableNode(tables.attribute_options, "attributeOption");

/** The columns of an attribute and of one of its options. The client decodes
 * the name and the text. */
const ATTRIBUTE_COLUMNS = pickedColumns({
  attribute_id: ATTRIBUTE.id,
  attribute_name: ATTRIBUTE.name,
  attribute_scope: ATTRIBUTE.scope,
  attribute_sort_order: ATTRIBUTE.sortOrder,
  option_attribute_id: OPTION.attributeId,
  option_id: OPTION.id,
  option_sort_order: OPTION.sortOrder,
  option_text: OPTION.text,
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

type SelectedAttributeRow = JoinedAttributeRow & {
  listing_id: number;
};

type CollectedAttributeRows = {
  attributes: Map<number, Attribute>;
  options: Map<number, AttributeOption>;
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

const collectUniqueAttributes = (
  acc: Map<number, Attribute>,
  row: JoinedAttributeRow,
): Map<number, Attribute> =>
  acc.has(row.attribute_id)
    ? acc
    : acc.set(row.attribute_id, {
        id: row.attribute_id,
        name: row.attribute_name,
        scope: row.attribute_scope,
        sortOrder: row.attribute_sort_order,
      });

const collectUniqueOptions = (
  acc: Map<number, AttributeOption>,
  row: JoinedAttributeRow,
): Map<number, AttributeOption> => {
  const option = rowOption(row);
  return option && !acc.has(option.id) ? acc.set(option.id, option) : acc;
};

/** Each attribute and each option of the rows, by id. */
const collectAttributeRows = (
  rows: JoinedAttributeRow[],
): CollectedAttributeRows => ({
  attributes: reduce(
    collectUniqueAttributes,
    new Map<number, Attribute>(),
  )(rows),
  options: reduce(
    collectUniqueOptions,
    new Map<number, AttributeOption>(),
  )(rows),
});

const buildAttributeGroups = (
  rows: JoinedAttributeRow[],
  collected: CollectedAttributeRows,
): AttributeWithOptions[] => [
  ...reduce(
    (acc: Map<number, AttributeWithOptions>, row: JoinedAttributeRow) => {
      const group = acc.get(row.attribute_id) ?? {
        ...requiredMapValue(collected.attributes, row.attribute_id),
        options: [],
      };
      if (row.option_id !== null) {
        group.options.push(requiredMapValue(collected.options, row.option_id));
      }
      return acc.set(row.attribute_id, group);
    },
    new Map<number, AttributeWithOptions>(),
  )(rows).values(),
];

const groupAttributeRows = (
  rows: JoinedAttributeRow[],
): AttributeWithOptions[] =>
  buildAttributeGroups(rows, collectAttributeRows(rows));

export const getAllAttributesWithOptions = async (): Promise<
  AttributeWithOptions[]
> =>
  groupAttributeRows(
    await queryAll<JoinedAttributeRow>(
      ATTRIBUTE_COLUMNS.decoded(
        sql`SELECT ${ATTRIBUTE_COLUMNS.list}
         FROM attributes AS attribute
         LEFT JOIN attribute_options AS attributeOption
           ON attributeOption.attribute_id = attribute.id
        ORDER BY attribute.sort_order, attribute.id,
                 attributeOption.sort_order, attributeOption.id`,
      ),
    ),
  );

const attributeJoinedSql = (id: number): SqlStatement =>
  ATTRIBUTE_COLUMNS.decoded(sql`SELECT ${ATTRIBUTE_COLUMNS.list}
       FROM attributes AS attribute
       LEFT JOIN attribute_options AS attributeOption
         ON attributeOption.attribute_id = attribute.id
      WHERE attribute.id = ${id}
      ORDER BY attributeOption.sort_order, attributeOption.id`);

const attributeFromRows = (
  rows: JoinedAttributeRow[],
): AttributeWithOptions | null => groupAttributeRows(rows)[0] ?? null;

/** One attribute with its options. A write sequence creates an attribute and
 * then its first option. The primary version cannot miss the row that the
 * create just made. */
export const {
  onPrimary: getAttributeWithOptionsOnPrimary,
  onReplica: getAttributeWithOptions,
} = onReplicaAndPrimary(attributeJoinedSql, attributeFromRows);

/** The attributes that one kind of record can select, with their options. */
export const selectableAttributes =
  (kind: AttributeTargetKind) => async (): Promise<AttributeWithOptions[]> =>
    filter((attribute: AttributeWithOptions) =>
      scopesOffering(kind).includes(attribute.scope),
    )(await getAllAttributesWithOptions());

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
  const unique = [...new Set(submitted)];
  const found = await txIdSet(tx, unique, selectableOptionIds(kind));
  return {
    selectable: submitted.filter((id) => found.has(id)),
    unselectable: unique.filter((id) => !found.has(id)),
  };
};

/** Whether a record selected an option of the attribute, and the scope does
 *  not offer the attribute to that kind of record. The read goes through the
 *  open transaction that will write the scope. */
export const scopeLeavesLinksBehind = async (
  tx: TxScope,
  attributeId: number,
  scope: string,
): Promise<boolean> => {
  const result = await tx.execute(
    sql`SELECT 1 FROM attribute_option_links AS attributeOptionLink
          JOIN attribute_options AS attributeOption
            ON attributeOption.id = attributeOptionLink.option_id
         WHERE attributeOption.attribute_id = ${attributeId}
           AND attributeOptionLink.entity_type NOT IN (${sqlList(kindsOfferedBy(scope))})
         LIMIT 1`,
  );
  return result.rows.length > 0;
};

const LISTING: AttributeTargetKind = "listing";
const USED_BY = tableNode(tables.listings, "listing");

/** One listing that selected one option. The client decodes the name. */
const OPTION_LISTING_COLUMNS = pickedColumns({
  active: USED_BY.active,
  id: USED_BY.id,
  name: USED_BY.name,
  option_id: tableNode(tables.attribute_option_links, "attributeOptionLink")
    .optionId,
});

type OptionListingRow = ListingOption & { option_id: number };

export type AttributeListingUse = {
  /** The ids of the listings that selected each option, keyed by option id.
   * Options no listing uses are absent from the map. */
  listingIdsByOption: Map<number, number[]>;
  /** The distinct listings behind those ids in id order. */
  listings: ListingOption[];
};

/** Which listings selected each of an attribute's options, in one read: the
 * per-option listing ids plus each used listing's id, name, and active flag.
 * Only the names of listings that actually use the attribute are read. */
export const getAttributeListingUse = async (
  attributeId: number,
): Promise<AttributeListingUse> => {
  const rows = await queryAll<OptionListingRow>(
    OPTION_LISTING_COLUMNS.decoded(
      sql`SELECT ${OPTION_LISTING_COLUMNS.list}
           FROM attribute_option_links AS attributeOptionLink
           JOIN attribute_options AS attributeOption
             ON attributeOption.id = attributeOptionLink.option_id
           JOIN listings AS listing
             ON listing.id = attributeOptionLink.entity_id
          WHERE attributeOptionLink.entity_type = ${LISTING}
            AND attributeOption.attribute_id = ${attributeId}
          ORDER BY attributeOptionLink.option_id,
                   attributeOptionLink.entity_id`,
    ),
  );
  const usedListings = sort(
    (a: OptionListingRow, b: OptionListingRow) => a.id - b.id,
  )(uniqueBy((row: OptionListingRow) => row.id)(rows));
  return {
    listingIdsByOption: groupToMap(
      (row: OptionListingRow) => row.option_id,
      (row) => row.id,
    )(rows),
    listings: usedListings.map(({ active, id, name }) => ({
      active,
      id,
      name,
    })),
  };
};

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

const selectedOptionRows = (
  listingIds: number[],
): Promise<SelectedAttributeRow[]> =>
  rowsForIds<SelectedAttributeRow>(listingIds, (idSlots) =>
    ATTRIBUTE_COLUMNS.decoded(
      sql`SELECT attributeOptionLink.entity_id AS listing_id,
                ${ATTRIBUTE_COLUMNS.list}
           FROM attribute_option_links AS attributeOptionLink
           JOIN attribute_options AS attributeOption
             ON attributeOption.id = attributeOptionLink.option_id
           JOIN attributes AS attribute
             ON attribute.id = attributeOption.attribute_id
          WHERE attributeOptionLink.entity_type = ${LISTING}
            AND attributeOptionLink.entity_id IN (${idSlots})
          ORDER BY attributeOptionLink.entity_id,
                   attribute.sort_order, attribute.id,
                   attributeOption.sort_order, attributeOption.id`,
    ),
  );

const selectedRowsForListing = groupToMap<
  SelectedAttributeRow,
  number,
  JoinedAttributeRow
>(
  (row) => row.listing_id,
  (row) => row,
);

export const getSelectedAttributesForListings = async (
  listingIds: number[],
): Promise<ListingAttributesById> => {
  const rows = await selectedOptionRows(unique(listingIds));
  const collected = collectAttributeRows(rows);
  return new Map(
    map(
      ([listingId, listingRows]: [number, JoinedAttributeRow[]]) =>
        [listingId, buildAttributeGroups(listingRows, collected)] as const,
    )([...selectedRowsForListing(rows)]),
  );
};
