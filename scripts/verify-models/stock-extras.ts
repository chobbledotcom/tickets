import * as v from "valibot";
import { ATTRIBUTE_OPTION_LINKS } from "#db/attributes.ts";
import { chooseItemImages } from "#db/image-selection.ts";
import { getImagesForItem, insertImageRecord } from "#db/images.ts";
import { createOwnerNote, getNoteRows } from "#db/notes/queries.ts";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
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
import { mapSequential, once } from "#fp";
import {
  corruptOneFact,
  type TlaFact,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import {
  addItem,
  addLocation,
  itemForm,
  locationForm,
  withStockDb,
  writeOutcome,
} from "#scripts/verify-models/stock-fixtures.ts";
import { requireValue } from "#shared/required-value.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { StockTargetKindSchema } from "#shared/stock/targets.ts";
import { NonEmptyStringSchema } from "#shared/validation/string.ts";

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

/* jscpd:ignore-start -- static data, not code */
const fields = {
  changed: "Bool",
  imagesAfterDelete: "Int",
  kind: "Str",
  laterImageUse: "Bool",
  laterNote: "Bool",
  notesAfterDelete: "Int",
  optionsAfterDelete: "Int",
  staleOutcome: "Str",
} as const;
/* jscpd:ignore-end */

type Fact = TlaFact<typeof fields>;

const facts = once(() =>
  withStockDb(() =>
    mapSequential(
      async (
        kind: (typeof StockTargetKindSchema.options)[number],
      ): Promise<Fact> => {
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
          `The model cannot save ${kind}`,
        );
        const old = await save(revision, []);
        const chosen = await ATTRIBUTE_OPTION_LINKS[kind].getIds(id);
        const retired = requireSuccess<{ id: number }, string>(
          await retire(saved.revision),
          `The model cannot retire ${kind}`,
        );
        const filename = v.parse(NonEmptyStringSchema, "example.png");
        const image = await insertImageRecord({
          filename,
          filenameThumb: filename,
          name: kind,
        });
        await settings.loadKeys([CONFIG_KEYS.PUBLIC_KEY]);
        requireSuccess(
          await chooseItemImages(target, [image.id], "owner"),
          `The model cannot add an image to ${kind}`,
        );
        requireValue(
          await createOwnerNote(target, "Before delete"),
          `The model cannot add a note to ${kind}`,
        );
        requireSuccess(
          await remove(retired.id),
          `The model cannot delete ${kind}`,
        );
        const laterImage = await chooseItemImages(target, [image.id], "owner");
        const laterNote = await createOwnerNote(target, "After delete");
        return {
          changed: chosen.length !== 1 || chosen[0] !== option.id,
          imagesAfterDelete: (await getImagesForItem(kind, id)).length,
          kind,
          laterImageUse: laterImage.ok,
          laterNote: laterNote !== null,
          notesAfterDelete: (await getNoteRows(kind, [id])).length,
          optionsAfterDelete: (await ATTRIBUTE_OPTION_LINKS[kind].getIds(id))
            .length,
          staleOutcome: writeOutcome(old),
        };
      },
    )(StockTargetKindSchema.options),
  ),
);

const modelData = (change?: (rows: Fact[]) => readonly Fact[]) => async () => {
  const rows = await facts();
  return tlaModule("StockRecordExtrasData", [
    tlaRecords("AttachmentFacts", fields, change ? change(rows) : rows),
  ]);
};

const control = (replacement: Partial<Fact>) =>
  modelData((rows) =>
    corruptOneFact(
      rows,
      ({ kind }) => kind === "stock_item",
      "The item fact is missing",
      (row) => ({ ...row, ...replacement }),
    ),
  );

export const stockRecordExtrasData = modelData();
export const staleChoiceData = control({
  changed: true,
  staleOutcome: "written",
});
export const leftoverImageData = control({ imagesAfterDelete: 1 });
export const lateNoteData = control({ laterNote: true, notesAfterDelete: 1 });
