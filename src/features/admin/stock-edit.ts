import type { TxScope } from "#db/client.ts";
import { readStockItemOn, stockItemWrites } from "#db/stock/items.ts";
import {
  readStockLocationOn,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import type { RevisionChecked } from "#db/stock/revision-writes.ts";
import { refuseTheWriteOn } from "#db/transaction-error.ts";
import {
  stockItemRecord,
  stockItemStatus,
} from "#shared/records/stock-items.ts";
import {
  stockLocationRecord,
  stockLocationStatus,
} from "#shared/records/stock-locations.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import { type OpenField, projectBodyFields } from "#shared/rest/field-reads.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { type RefusalWords, writeLogged } from "#shared/rest/record-command.ts";
import { okResult, type Result } from "#shared/result.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const API_ATTRIBUTE_OPTION_REFUSAL =
  "attribute_option_ids must name options that this stock record can select";

type StockBody = Record<string, unknown> & {
  attribute_option_ids?: number[] | undefined;
  attributeRefusalMessage?: string | undefined;
  revision?: number | null | undefined;
};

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
  const log = logNameActivity(spec.activityName);
  return {
    toCreateInput: (body: StockBody) =>
      okResult(
        withRevisionAndAttributes(
          projectBodyFields(spec.fields, body, null),
          body,
          null,
        ),
      ),
    updateFromBody: (id: number, body: StockBody) => {
      const revision = body.revision ?? null;
      const input = async (tx: TxScope) => {
        const values = projectBodyFields(
          spec.fields,
          body,
          await spec.load(tx, id),
        );
        refuseTheWriteOn(fieldsTooLongErrorOrNull(spec.fields, values));
        return withRevisionAndAttributes(values, body, revision);
      };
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
