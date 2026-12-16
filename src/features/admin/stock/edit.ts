import type { TxScope } from "#db/client.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  readStockItemOn,
  type StockItem,
  stockItemWrites,
  updateStockItemWithImpact,
} from "#db/stock/items.ts";
import {
  readStockLocationOn,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import type { RevisionChecked } from "#db/stock/revision-writes.ts";
import {
  refuseTheWriteOn,
  TransactionValidationError,
} from "#db/transaction-error.ts";
import {
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import {
  bodyMappers,
  type OpenField,
  readOpenBody,
} from "#shared/rest/field-reads.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { type RefusalWords, writeLogged } from "#shared/rest/record-command.ts";
import { catchValidationRefusal } from "#shared/rest/write-error.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { CatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";
import type { StockItemSaveFailure } from "#shared/stock/items.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { bodyConfirmImpact } from "./impact-response.ts";

const ATTRIBUTES_FEATURE_REFUSAL =
  "attribute_option_ids needs attributes turned on";
const API_ATTRIBUTE_OPTION_REFUSAL =
  "attribute_option_ids must name options that this stock record can select";

type StockBody = Record<string, unknown> & {
  attribute_option_ids?: number[] | undefined;
  attributeRefusalMessage?: string | undefined;
  revision?: number | null | undefined;
};

const attributesClosedError = (body: StockBody): string | null =>
  body.attribute_option_ids !== undefined && !settingsRead.features.attributes
    ? ATTRIBUTES_FEATURE_REFUSAL
    : null;

const withRevisionAndAttributes = <Values extends object>(
  values: Values,
  body: StockBody,
  expectedRevision: number | null,
): Values & RevisionChecked => ({
  ...values,
  attributeOptionIds: body.attribute_option_ids,
  attributeRefusalMessage:
    body.attributeRefusalMessage ?? API_ATTRIBUTE_OPTION_REFUSAL,
  expectedRevision,
});

const readSparseInput =
  <const Fields extends readonly OpenField[], Row extends { name: string }>(
    fields: Fields,
    load: (tx: TxScope, id: number) => Promise<Row>,
    id: number,
    body: StockBody,
    revision: number | null,
  ) =>
  async (tx: TxScope) => {
    const read = readOpenBody(fields, body, await load(tx, id));
    if (!read.ok) throw new TransactionValidationError(read.error);
    refuseTheWriteOn(attributesClosedError(body));
    refuseTheWriteOn(fieldsTooLongErrorOrNull(fields, read.value));
    return withRevisionAndAttributes(read.value, body, revision);
  };

/** Update one stock item via sparse JSON body, surfacing structured catalog
 *  impact details if moving pools changes active orders. */
export const updateStockItemFromApiBody = async (
  id: number,
  body: StockBody,
): Promise<
  | Result<StockItem, StockItemSaveFailure | CatalogImpactRefusal>
  | { readonly ok: false; readonly validationError: string }
> => {
  const revision = body.revision ?? null;
  const confirmImpact = bodyConfirmImpact(body);
  const loadInput = readSparseInput(
    STOCK_SYSTEM.fields.item,
    readStockItemOn,
    id,
    body,
    revision,
  );
  const outcome = await catchValidationRefusal(() =>
    updateStockItemWithImpact(id, revision, async (tx) => ({
      ...(await loadInput(tx)),
      confirmImpact,
    })),
  );
  return "kind" in outcome
    ? { ok: false, validationError: outcome.message }
    : outcome;
};

const stockEditsFor = <
  const Fields extends readonly OpenField[],
  Row extends { name: string },
  Failure extends string,
>(spec: {
  activityName: string;
  fields: Fields;
  load: (tx: TxScope, id: number) => Promise<Row>;
  update: (
    id: number,
    revision: number | null,
    input: (tx: TxScope) => Promise<FieldsInput<Fields> & RevisionChecked>,
    tx?: TxScope,
  ) => Promise<Result<Row, Failure>>;
  words: RefusalWords<Failure>;
}) => {
  const { toCreateInput } = bodyMappers(spec.fields);
  const log = logNameActivity(spec.activityName);
  return {
    toCreateInput: (body: StockBody) => {
      const closed = attributesClosedError(body);
      if (closed !== null) return errorResult(closed);
      const read = toCreateInput(body);
      return read.ok
        ? okResult(withRevisionAndAttributes(read.value, body, null))
        : read;
    },
    updateFromBody: (id: number, body: StockBody) => {
      const revision = body.revision ?? null;
      const input = readSparseInput(spec.fields, spec.load, id, body, revision);
      return writeLogged<Row, Failure>({
        log: (row, tx) => log(row.name, "updated", tx),
        words: { ...spec.words, transaction: "shared" },
        write: (tx) => spec.update(id, revision, input, tx),
      });
    },
  };
};

/** Both stock editors send their sparse changes here. */
export const STOCK_EDITS = {
  stock_item: stockEditsFor({
    activityName: stockItemRecord.activityName,
    fields: STOCK_SYSTEM.fields.item,
    load: readStockItemOn,
    update: stockItemWrites.updateFrom,
    words: stockItemStatus.refusals,
  }),
  stock_location: stockEditsFor({
    activityName: stockLocationRecord.activityName,
    fields: STOCK_SYSTEM.fields.location,
    load: readStockLocationOn,
    update: stockLocationWrites.updateFrom,
    words: stockLocationStatus.refusals,
  }),
};
