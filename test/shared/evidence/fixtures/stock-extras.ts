import * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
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
import { mapSequential } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import { StockTargetKindSchema } from "#shared/stock/targets.ts";
import { NonEmptyStringSchema } from "#shared/validation/string.ts";
import {
  addItem,
  addLocation,
  itemForm,
  locationForm,
  withStockDb,
  writeOutcome,
} from "./stock-fixtures.ts";

const fixtureCommands = <Row extends { id: number; revision: number }, Input>(
  row: Row,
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
  ...row,
  remove,
  retire: (revision: number) =>
    transition(row.id, { event: "retire", revision }),
  save: (revision: number, attributeOptionIds: number[]) =>
    update(row.id, { ...form(revision), attributeOptionIds }),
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

export const observeRecordExtras = () =>
  withStockDb(() =>
    mapSequential(
      async (kind: (typeof StockTargetKindSchema.options)[number]) => {
        const { id, remove, retire, revision, save } = await commands[kind]();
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
        const saved = requireSuccess<{ revision: number }, string>(
          await save(revision, [option.id]),
          `Cannot save ${kind}`,
        );
        const old = await save(revision, []);
        const chosen = await ATTRIBUTE_OPTION_LINKS[kind].getIds(id);
        const retired = requireSuccess<{ id: number }, string>(
          await retire(saved.revision),
          `Cannot retire ${kind}`,
        );
        const filename = v.parse(NonEmptyStringSchema, "example.png");
        const image = await insertImageRecord({
          filename,
          filenameThumb: filename,
          name: kind,
        });
        requireSuccess(
          await chooseItemImages(target, [image.id]),
          `Cannot add an image to ${kind}`,
        );
        // The image write invalidates the settings cache. Notes need the owner key.
        await settings.loadKeys([CONFIG_KEYS.PUBLIC_KEY]);
        const noteId = requireValue(
          await createOwnerNote(target, "Before delete"),
          `Cannot add a note to ${kind}`,
        );
        const attachments = async () => ({
          images: (await getImagesForItem(kind, id)).map((row) => row.id),
          notes: (await getNoteRows(kind, [id])).map((row) => row.id),
          options: await ATTRIBUTE_OPTION_LINKS[kind].getIds(id),
        });
        const before = await attachments();
        requireSuccess(await remove(retired.id), `Cannot delete ${kind}`);
        const after = await attachments();
        const laterImage = await chooseItemImages(target, [image.id]);
        const laterNote = await createOwnerNote(target, "After delete");
        return {
          after,
          afterRetry: await attachments(),
          before,
          chosen,
          imageId: image.id,
          kind,
          laterImage: writeOutcome(laterImage),
          laterNote,
          noteId,
          optionId: option.id,
          staleOutcome: writeOutcome(old),
        };
      },
    )(StockTargetKindSchema.options),
  );
