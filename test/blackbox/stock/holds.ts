import { sql } from "#db/sql.ts";
import { stockHoldApi } from "#features/stock/api-schema.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import type { Row } from "#test/blackbox/stock/items.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";

export const disableBeforeWrite = () =>
  writeBeforeTransaction(
    sql`UPDATE settings SET value = json_set(value, '$.warehouse', json('false')) WHERE key = 'enabled_features'`,
  );

export const HOLD_API = "/api/admin/stock-holds";

export const holdBody = (
  item: Pick<Row, "id" | "quantity" | "revision">,
  heldFor = "Ada",
  lastDay = "2099-01-01",
  quantity = item.quantity,
  idempotencyKey: string = crypto.randomUUID(),
) => ({
  held_for: heldFor,
  idempotency_key: idempotencyKey,
  last_day: lastDay,
  quantity,
  revision: item.revision,
  stock_item_id: item.id,
});

export const placeHold = async (
  api: Api,
  ...args: Parameters<typeof holdBody>
) =>
  expectJson(
    await api.post(HOLD_API, holdBody(...args)),
    201,
    stockHoldApi.createResponseSchema,
  ).hold;

export const releaseHold = (
  api: Api,
  hold: { id: number; revision: number; stock_item_id: number },
) =>
  api.post(`${HOLD_API}/${hold.id}/release`, {
    revision: hold.revision,
    stock_item_id: hold.stock_item_id,
  });
