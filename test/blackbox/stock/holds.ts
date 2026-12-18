import { expect } from "@std/expect";
import { stockHoldApi } from "#shared/admin-api-stock-holds.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { Page } from "#test/blackbox/driver.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import {
  readForecast,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import type { Row } from "#test/blackbox/stock/items.ts";

export const HOLD_API = "/api/admin/stock-holds";

export const holdBody = (
  item: Pick<Row, "id" | "revision">,
  heldFor: string,
  lastDay: string,
  quantity = 1,
) => ({
  held_for: heldFor,
  idempotency_key: crypto.randomUUID(),
  last_day: lastDay,
  quantity,
  revision: item.revision,
  stock_item_id: item.id,
});

export const placeHold = async (
  api: Api,
  ...args: Parameters<typeof holdBody>
) =>
  wireAnswer(
    await api.post(HOLD_API, holdBody(...args)),
    stockHoldApi.createResponseSchema,
    201,
  ).hold;

export const releaseHold = (
  api: Api,
  hold: { id: number; revision: number; stock_item_id: number },
) =>
  api.post(`${HOLD_API}/${hold.id}/release`, {
    revision: hold.revision,
    stock_item_id: hold.stock_item_id,
  });

export const expectHoldLocation = (
  page: Page,
  heldFor: string,
  locationId: number,
) => {
  const held = recordRows(page).find(({ row }) =>
    row.textContent.includes(heldFor),
  );
  const { row } = requireValue(held, `Expected a hold for ${heldFor}`);
  expect(row.outerHTML).toContain(
    `href="/admin/stock/locations/${locationId}"`,
  );
};

export const expectSaturdayShortage = async (api: Api) => {
  const forecast = await readForecast(api, `?from=${SAT}&to=${SUN}`);
  expect(forecast.days[0]?.resources[0]).toMatchObject({
    needed: 1,
    shortage: 1,
    usable_supply: 0,
  });
  return forecast;
};
