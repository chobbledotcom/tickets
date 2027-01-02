// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { chooseItemImages } from "#db/image-selection.ts";
import { getImagesForItem, insertImageRecord } from "#db/images.ts";
import { createOwnerNote, getNoteRows } from "#db/notes/queries.ts";
import { records } from "#db/record-table.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import {
  deleteStockItem,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import {
  deleteStockLocation,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { ATTRIBUTE_OPTION_LINKS } from "#features/attributes/db.ts";
import { sortStrings } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import { StockTargetKindSchema } from "#shared/stock/targets.ts";
import { NonEmptyStringSchema } from "#shared/validation/string.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import {
  addItem,
  addLocation,
  itemForm,
  locationForm,
  withStockDb,
  writeOutcome,
} from "./fixtures.ts";

const fixtureCommands = <Input>(
  row: { id: number; revision: number },
  remove: (id: number) => Promise<Result<null, string>>,
  transition: (
    id: number,
    command: { event: "retire"; revision: number },
  ) => Promise<Result<{ id: number }, string>>,
  update: (
    id: number,
    input: Input & { attributeOptionIds: number[] },
  ) => Promise<Result<{ revision: number }, string>>,
  form: (revision: number) => Input,
) => ({
  id: row.id,
  remove,
  retire: (revision: number) =>
    transition(row.id, { event: "retire", revision }),
  save: (attributeOptionIds: number[]) =>
    update(row.id, { ...form(row.revision), attributeOptionIds }),
});

const commands = {
  stock_item: async () => {
    const bin = await addLocation("HOME", "");
    const item = await addItem("TENT", bin.id);
    return fixtureCommands(
      item,
      deleteStockItem,
      transitionStockItem,
      stockItemWrites.update,
      (revision) => itemForm(item.sku, bin.id, revision),
    );
  },
  stock_location: async () => {
    const location = await addLocation("SHED", "");
    return fixtureCommands(
      location,
      deleteStockLocation,
      transitionStockLocation,
      stockLocationWrites.update,
      (revision) => locationForm(location.code, "", revision),
    );
  },
};

it("keeps the current option on stale saves and removes all links on deletion", () =>
  withStockDb(async () => {
    const kinds = StockTargetKindSchema.options;
    expect(sortStrings([...kinds])).toEqual(["stock_item", "stock_location"]);
    const empty = { images: [], notes: [], options: [] };
    for (const kind of kinds) {
      const { id, remove, retire, save } = await commands[kind]();
      const target = { id, kind };
      const attribute = await records.attributes.insert({
        name: `Power ${kind}`,
        scope: "all",
      });
      const option = await records.attribute_options.insert({
        attributeId: attribute.id,
        sortOrder: 0,
        text: "Mains",
      });
      const saved = requireSuccess(
        await save([option.id]),
        `Cannot save ${kind}`,
      );
      expect(writeOutcome(await save([]))).toBe("stale");
      const options = ATTRIBUTE_OPTION_LINKS[kind];
      expect(await options.getIds(id)).toEqual([option.id]);
      const retired = requireSuccess(
        await retire(saved.revision),
        `Cannot retire ${kind}`,
      );
      const filename = v.parse(NonEmptyStringSchema, "example.png");
      const image = await insertImageRecord({
        filename,
        filenameThumb: filename,
        name: kind,
      });
      const attach = () =>
        withOwnerRole(() => chooseItemImages(target, [image.id]));
      requireSuccess(await attach(), `Cannot add an image to ${kind}`);
      // The image write invalidates the settings cache. Notes need the owner key.
      await settings.loadKeys([CONFIG_KEYS.PUBLIC_KEY]);
      const noteId = requireValue(
        await createOwnerNote(target, "Before delete"),
        `Cannot add a note to ${kind}`,
      );
      const attachments = async () => ({
        images: (await getImagesForItem(kind, id)).map((row) => row.id),
        notes: (await getNoteRows(kind, [id])).map((row) => row.id),
        options: await options.getIds(id),
      });
      expect(await attachments()).toEqual({
        images: [image.id],
        notes: [noteId],
        options: [option.id],
      });
      requireSuccess(await remove(retired.id), `Cannot delete ${kind}`);
      expect(await attachments()).toEqual(empty);
      expect(writeOutcome(await attach())).toBe("notFound");
      expect(await createOwnerNote(target, "After delete")).toBeNull();
      expect(await attachments()).toEqual(empty);
    }
  }));
