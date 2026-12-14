import { expect } from "@std/expect";
import { t } from "#i18n";
import { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { type App, inProcess } from "#test/blackbox/driver.ts";
import { formToken } from "#test/blackbox/settings.ts";
import {
  allocations,
  SHEET,
  wireAnswer,
} from "#test/blackbox/stock-allocations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

export const checkPreviewHires = async (owner: App) => {
  const api = createSessionApi(
    inProcess,
    owner.cookieHeader(),
    await formToken(owner),
  );
  const { days } = wireAnswer(
    await api.get("/api/admin/warehouse/forecast"),
    StockForecastResponseSchema,
  );
  expect(days[0]?.alerts).toMatchObject([
    { attendee_name: "Leon Price", kind: "overdue_return", sku: "PA-03" },
  ]);
  expect(days[0]?.unassigned_bookings).toEqual([]);
  expect(days[0]?.resources.find((row) => row.sku === "PWR-10")).toMatchObject({
    allocated: 4,
    needed: 4,
    spare: 16,
  });
  const peak = days[4];
  expect(
    peak?.resources.find((row) => row.name === "Stage Lights"),
  ).toMatchObject({
    allocated: 1,
    needed: 6,
    out_of_service: 1,
    shortage: 3,
    usable_supply: 3,
  });
  expect(
    peak?.unassigned_bookings.map((row) => row.attendee_name).toSorted(),
  ).toEqual(["Ellis Wong", "Imani Cole", "Robin Ford"]);
  expect(days[9]?.unassigned_bookings).toMatchObject([
    { attendee_name: "Morgan Bell", unassigned_count: 5 },
  ]);
  const sheet = await owner.get(SHEET);
  expect(sheet.status).toBe(200);
  expectIncludesAll(sheet.html, [
    "Tour Van",
    "PA-02",
    "MIC-02",
    "MIC-03",
    "LED-01",
    "LED-02",
    "DMX-5",
    "PWR-10",
    t("stock.allocation.checkout_all", { count: 4 }),
    t("stock.allocation.return_all", { count: 6 }),
  ]);
  const rows = await allocations(api).list();
  expect(rows.filter((row) => row.status === "returned")).toMatchObject([
    { quantity: 1, revision: 2 },
  ]);
  return rows;
};
