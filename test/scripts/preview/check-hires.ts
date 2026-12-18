import { expect } from "@std/expect";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { type App, inProcess } from "#test/blackbox/driver.ts";
import { recordPanel } from "#test/blackbox/record-pages.ts";
import {
  allocations,
  readForecast,
  SHEET,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { findLinkByText, pageText } from "#test-utils/test-browser/parsing.ts";

export const checkPreviewHires = async (owner: App) => {
  const api = createSessionApi(inProcess, owner.cookieHeader());
  const stock = await owner.get("/admin/stock/items");
  const cables = requireValue(
    findLinkByText(stock, "Power Cables"),
    "No power cables in the preview",
  );
  const panel = recordPanel(
    await owner.get(cables.href),
    t("stock.hold.heading"),
  );
  expectIncludesAll(pageText(panel), [
    t("stock.hold.totals", { free: 2, held: 3 }),
    "Alice",
    "Bob",
  ]);
  const { days } = await readForecast(api);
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
