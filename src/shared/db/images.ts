/**
 * First-class uploaded images and their ordered item links.
 */

import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { removalWithChildren } from "#db/child-rows.ts";
import {
  executeBatch,
  queryAllPrimary,
  resultRows,
  type TxScope,
  useTransaction,
} from "#db/client.ts";
import { defineItemLinkTable, itemLinksOfOwner } from "#db/item-link-table.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { columnsNamed, pickedColumns } from "#db/picked-columns.ts";
import { readOneRow, readRows } from "#db/read.ts";

import {
  allRowsNewestFirst,
  existsOn,
  records,
  rowValuesOf,
} from "#db/record-table.ts";
import { onReplicaAndPrimary } from "#db/replica-or-primary.ts";
import { type ReadByIds, readForIds } from "#db/rows-for-ids.ts";
import {
  among,
  and,
  type Expr,
  equal,
  not,
  or,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsVersionIncrement } from "#db/settings/cache.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { groupToMap, mapParallel, unique } from "#fp";
import { decryptImageFilenameOrEmpty } from "#shared/images/broken.ts";
import type { PickerImage } from "#shared/images/picker.ts";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  itemLinkTargets,
} from "#shared/item-links/target.ts";
import type { ChangeOrder } from "#shared/reorder.ts";
import { requireValue } from "#shared/required-value.ts";
import type { NonEmptyString } from "#shared/validation/string.ts";
import type { Image, ImageUse, ItemImageColumns } from "#types";

export type ImageInput = {
  name: string;
  filename: NonEmptyString;
  filenameThumb: NonEmptyString;
  altText?: string | undefined;
};

/** Every image, newest first. */
export const getAllImages = allRowsNewestFirst(tables.images);

/** The first image of an item as a read projects it: sealed, or "" when the
 *  item has no image. */
export type SealedItemImages = {
  readonly [Value in keyof ItemImageColumns]: EnvKeyEncrypted | "";
};

/** One column of the first image of an item, or "" when it has none. */
const firstImageValue = (
  itemType: ItemLinkType,
  itemIdExpr: SqlStatement,
  column: "alt_text" | "filename" | "filename_thumb",
): Expr<EnvKeyEncrypted | ""> =>
  valued(sql`COALESCE((SELECT ${sqlName(`image.${column}`)}
      FROM image_uses AS imageUse
      JOIN images AS image ON image.id = imageUse.image_id
     WHERE imageUse.item_type = ${sqlLiteral(itemType)}
       AND imageUse.item_id = ${itemIdExpr}
       AND image.delete_pending = 0
     ORDER BY imageUse.sort_order ASC, imageUse.image_id ASC
     LIMIT 1), '')`);

/** The sealed first-image values of an item, for a builder select. Open them
 *  with {@link openItemImages}. */
export const itemImageValues = (
  itemType: ItemLinkType,
  itemIdExpr: SqlStatement,
): { [Value in keyof ItemImageColumns]: Expr<EnvKeyEncrypted | ""> } => ({
  imageAltText: firstImageValue(itemType, itemIdExpr, "alt_text"),
  imageThumbUrl: firstImageValue(itemType, itemIdExpr, "filename_thumb"),
  imageUrl: firstImageValue(itemType, itemIdExpr, "filename"),
});

/** The same values as a column list for a read written by hand. */
export const imageFilenameSubqueries = (
  itemType: ItemLinkType,
  itemIdExpr: SqlStatement,
): SqlStatement => pickedColumns(itemImageValues(itemType, itemIdExpr)).list;

/** Open the projected first-image values of an item. A filename that will not
 *  open reads as the broken-image marker. */
export const openItemImages = async (
  sealed: SealedItemImages,
  source: string,
): Promise<ItemImageColumns> => ({
  imageAltText:
    sealed.imageAltText === "" ? "" : await decrypt(sealed.imageAltText),
  imageThumbUrl: await decryptImageFilenameOrEmpty(
    sealed.imageThumbUrl,
    `${source} thumbnail image`,
  ),
  imageUrl: await decryptImageFilenameOrEmpty(
    sealed.imageUrl,
    `${source} image`,
  ),
});

/** The id and the files of an image, for a read that names its own columns. */
const imageFileColumns = columnsNamed([
  "altText",
  "filename",
  "filenameThumb",
  "id",
]);

/** The stored images with these ids, in the given order. An id the library
 *  lacks is left out. The read uses the primary because the form can name an
 *  image that a previous request uploaded. */
export const getImagesByIds = async (
  ids: readonly number[],
): Promise<PickerImage[]> => {
  const wanted = unique([...ids]);
  if (wanted.length === 0) return [];
  const rows = await queryAllPrimary(
    from(tables.images)
      .where((image) => [
        among(image.id, wanted),
        equal(image.deletePending, 0),
      ])
      .select((image) => ({
        filenameThumb: image.filenameThumb,
        id: image.id,
        name: image.name,
      })),
  );
  const byId = new Map(rows.map((image) => [image.id, image]));
  return wanted.flatMap((id) => {
    const image = byId.get(id);
    return image === undefined ? [] : [image];
  });
};

/** The images attached to one item, in the order the operator arranged them.
 * Both image reads below want the same rows and differ only in which columns
 * they open, so they say it once here. */
const imagesOfItem = (itemType: ItemLinkType, itemId: number) =>
  from(tables.image_uses, { image: {} })
    .where((use) => [
      ...itemLinkTargets.where(
        itemLinkTargets.of(itemType)(itemId),
        "imageUse",
      ),
      equal(use.image.deletePending, 0),
    ])
    .orderBy((use) => [use.sortOrder, use.imageId]);

export const getImageFilenamesForItem = async (
  itemType: ItemLinkType,
  itemId: number,
): Promise<ItemImageColumns> => {
  const image = await readOneRow(
    imagesOfItem(itemType, itemId)
      .limit(1)
      .select((use) => imageFileColumns(use.image)),
  );
  if (!image) return { imageAltText: "", imageThumbUrl: "", imageUrl: "" };
  return {
    imageAltText: image.altText,
    imageThumbUrl: image.filenameThumb,
    imageUrl: image.filename,
  };
};

const fullImagesOfItem = (itemType: ItemLinkType, itemId: number) =>
  imagesOfItem(itemType, itemId).select((use) => ({
    ...imageFileColumns(use.image),
    deletePending: use.image.deletePending,
    name: use.image.name,
  }));

export const getImagesForItem = (
  itemType: ItemLinkType,
  itemId: number,
): Promise<Image[]> => readRows(fullImagesOfItem(itemType, itemId));

const openGroupImage = async (row: SealedItemImages & { id: number }) =>
  [row.id, await openItemImages(row, `group ${row.id}`)] as const;

/** Read only the first picture of each group, in the operator's image order. */
export const getGroupCardImages: ReadByIds<ItemImageColumns> = async (ids) => {
  const rows = await readForIds(ids, () =>
    readRows(
      from(tables.groups)
        .where((group) => among(group.id, ids))
        .select((group) => ({
          id: group.id,
          ...itemImageValues("group", group.id),
        })),
    ),
  );
  return new Map(await mapParallel(openGroupImage)(rows));
};

/** The columns of one link between an image and a record. */
const imageUseColumns = columnsNamed([
  "imageId",
  "itemId",
  "itemType",
  "sortOrder",
]);

/** The item links of several images, keyed by image id. One query covers the
 *  whole list. An image with no links has no entry. The links of one image
 *  stay in the order the image's own read answers them. */
export const getImageUsesForImages = async (
  imageIds: readonly number[],
): Promise<Map<number, ImageUse[]>> => {
  const rows = await readForIds(imageIds, () =>
    readRows(
      from(tables.image_uses)
        .where((use) => among(use.imageId, imageIds))
        .orderBy((use) => [use.imageId, use.itemType, use.itemId])
        .select(imageUseColumns),
    ),
  );
  return groupToMap(
    (use: ImageUse) => use.imageId,
    (use: ImageUse) => use,
  )(rows);
};
const imageUseQuery = (imageId: number) =>
  itemLinksOfOwner(tables.image_uses, tables.images, imageId).select(
    imageUseColumns,
  );

/** Read the uses that govern an image write on its open transaction. */
export const getImageUsesForImageOn = async (
  tx: TxScope,
  imageId: number,
): Promise<ImageUse[]> =>
  resultRows(await tx.execute(imageUseQuery(imageId))) as ImageUse[];

/** The links of one image. The primary version answers a write that just
 *  committed them, so a lagging replica cannot answer with the links that it
 *  replaced. */
export const {
  onPrimary: getImageUsesForImageOnPrimary,
  onReplica: getImageUsesForImage,
} = onReplicaAndPrimary(
  imageUseQuery,
  (uses): ImageUse[] => uses as ImageUse[],
);

const imageUseOrder = defineOrderedCollection({
  key: "image_id",
  scope: ["item_type", "item_id"] as const,
  table: "image_uses",
});

/** Read the current selection and change its order in the same transaction. */
export const moveItemImage = (
  target: ItemLinkTarget,
  change: ChangeOrder<number>,
) =>
  useTransaction(undefined, async (transaction) => {
    const query = imagesOfItem(target.kind, target.id).select((use) => ({
      id: use.imageId,
    }));
    const rows = resultRows(await transaction.execute(query));
    return change(
      rows.map((row) => row.id),
      (keys) =>
        imageUseOrder.arrange({
          keys,
          scope: [target.kind, target.id],
          transaction,
        }),
    );
  });

/** The image link table's insert, clear, and replace steps. */
export const imageLinks = defineItemLinkTable(
  tables.image_uses,
  tables.images,
  (id) => from(tables.images).where({ deletePending: 0, id }).exists(),
);

/** One record's full image selection, and the transaction to write it in. */
export type ImageItemWrite = {
  imageIds: readonly number[];
  itemId: number;
  itemType: ItemLinkType;
  transaction?: TxScope;
};

/** Set one record's images to exactly the given ids. A link lands only while
 *  its image and record still exist. Pass an open transaction so the links
 *  commit with the write that owns the record. */
export const setImagesForItem = async ({
  imageIds,
  itemId,
  itemType,
  transaction,
}: ImageItemWrite): Promise<void> => {
  const target = itemLinkTargets.of(itemType)(itemId);
  const uniqueIds = unique([...imageIds]);
  const statements = [
    imageLinks.clearForItemStatement(target),
    ...uniqueIds.map((imageId, index) =>
      imageLinks.linkStatement(imageId, target, { sortOrder: index }),
    ),
  ];
  if (transaction === undefined) {
    await executeBatch(statements);
    return;
  }
  await transaction.batch(statements);
};

export const appendImageToItem = (
  imageId: number,
  target: ItemLinkTarget,
  tx?: TxScope,
): Promise<boolean> =>
  useTransaction(tx, async (transaction) => {
    const sortOrder = await imageUseOrder.next({
      scope: [target.kind, target.id],
      transaction,
    });
    const result = await transaction.execute(
      imageLinks.linkStatement(imageId, target, { sortOrder }),
    );
    return result.rowsAffected === 1;
  });

/** Drop this image's links to every record other than the ones named. Naming
 *  none of them drops all of its links. */
const clearStaleItemLinkTargetsStatement = (
  imageId: number,
  targets: readonly ItemLinkTarget[],
): SqlStatement => {
  const kept = targets.map((target) => and(...itemLinkTargets.where(target)));
  return deleteFrom(tables.image_uses).where((use) => [
    equal(use.imageId, imageId),
    kept.length === 0 ? true : not(or(...kept)),
  ]);
};

/** Set one image's links to exactly the records named. Naming none of them
 *  drops all of its links. Pass an open transaction so the row write and the
 *  links commit together. */
export const setItemsForImage = (
  imageId: number,
  targets: readonly ItemLinkTarget[],
  transaction?: TxScope,
): Promise<void> =>
  imageLinks.replaceWith(
    imageId,
    targets,
    transaction,
    async (id, uniqueTargets, tx) => {
      const sortOrders = await imageUseOrder.nextMany({
        items: uniqueTargets.map((target) => ({
          scope: [target.kind, target.id],
        })),
        transaction: tx,
      });
      return [
        clearStaleItemLinkTargetsStatement(id, uniqueTargets),
        ...uniqueTargets.map((target, index) =>
          imageLinks.linkStatement(id, target, {
            sortOrder: requireValue(
              sortOrders[index],
              "Image link sort order missing",
            ),
          }),
        ),
      ];
    },
  );

/** Run one images-row write with the shared version bump in the same
 * transaction. */
const withImageVersionBump = <T>(
  write: (transaction: TxScope) => Promise<T>,
  transaction?: TxScope,
): Promise<T> =>
  useTransaction(transaction, async (tx) => {
    const result = await write(tx);
    await tx.execute(settingsVersionIncrement());
    return result;
  });

/** The insert of one image record, on an open transaction. */
const insertImage = async (
  transaction: TxScope,
  input: ImageInput,
): Promise<Image> => {
  const [image] = resultRows(
    await transaction.execute(
      await records.images.insertStatement({
        altText: input.altText ?? "",
        filename: input.filename,
        filenameThumb: input.filenameThumb,
        name: input.name,
      }),
    ),
  );
  return requireValue(image, "The image insert gave back no row");
};

/** Insert one image record. The insert is unconditional, so the written row
 * always comes back. */
export const insertImageRecord = (
  input: ImageInput,
  transaction?: TxScope,
): Promise<Image> =>
  withImageVersionBump((tx) => insertImage(tx, input), transaction);

/** Update one image record's metadata. Returns null when the id names no
 * row. The update takes its SET clause from the provided columns alone. An
 * input with no defined value names no column to write: it throws here
 * instead of wiping a stored field or failing at the database. Pass an open
 * transaction so the row and its links commit together. */
export const updateImageRecord = async (
  id: number,
  input: Partial<ImageInput> & { deletePending?: boolean },
  transaction?: TxScope,
): Promise<Image | null> => {
  if (Object.values(input).every((value) => value === undefined)) {
    throw new Error(`Image ${id} update names no column to write`);
  }
  return withImageVersionBump(
    async (tx) =>
      resultRows(
        await tx.execute(
          await records.images.updateStatement(
            id,
            rowValuesOf(tables.images, input),
          ),
        ),
      )[0] ?? null,
    transaction,
  );
};

const imageRemoval = removalWithChildren(tables.images, [
  [tables.image_uses, "image_id"],
]);

export const deleteImageRecord = (imageId: number): Promise<boolean> =>
  useTransaction(undefined, async (tx) => {
    if (!(await existsOn(tx, records.images.byId(imageId)))) return false;
    await tx.batch([...imageRemoval(imageId), settingsVersionIncrement()]);
    return true;
  });
