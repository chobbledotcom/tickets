import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { StockReservationView } from "#db/stock/booking-stock.ts";
import {
  type DeliveryBookingView,
  type DeliveryDayGroup,
  type DeliveryStockLine,
  renderRunSheetDays,
} from "#features/deliveries/run-sheet.tsx";
import { t } from "#i18n";
import { READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testDate } from "#test-utils/dates.ts";
import { withEnv } from "#test-utils/env.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const TODAY = testDate("2026-06-16");

const booking = (
  over: Partial<DeliveryBookingView> = {},
): DeliveryBookingView => ({
  address: "1 Test Street",
  attendeeId: 5,
  attendeeName: "Alice",
  legs: [
    {
      agentName: "Van 1",
      date: "2026-06-16",
      done: false,
      kind: "start",
      time: "09:00",
    },
  ],
  listingId: 9,
  listingName: "Bouncy Castle",
  phone: "07700900000",
  ticketToken: "TOKEN123",
  ...over,
});

const group = (bookings: DeliveryBookingView[]): DeliveryDayGroup => ({
  bookings,
  date: TODAY,
});

const renderBody = async (
  day: DeliveryDayGroup,
  bodyTemplate = "",
  selectedDate?: typeof TODAY,
): Promise<string> => {
  const [rendered] = await withRequestContext(() =>
    renderRunSheetDays([day], {
      bodyTemplate,
      headingTemplate: "",
      phonePrefix: "44",
      selectedDate,
      today: TODAY,
    }),
  );
  return rendered?.bodyHtml ?? "";
};

const stockRow = (
  over: Partial<StockReservationView> = {},
): StockReservationView => ({
  canCheckOut: true,
  extra: 0,
  id: 10,
  itemRevision: 1,
  lastDay: testDate("2026-06-16"),
  locationId: 3,
  locationPath: "WH/A1",
  name: "Speaker",
  poolId: null,
  quantity: 1,
  rawItemStatus: "available",
  revision: 2,
  sku: "SPK-1",
  status: "reserved",
  stockItemId: 20,
  trackingMode: "unit",
  ...over,
});

const stockLine = (
  over: Partial<DeliveryStockLine> = {},
): DeliveryStockLine => ({
  allowedEvents: ["check_out"],
  bookingId: 100,
  handover: {
    blockers: [],
    broken: false,
    checkedOut: false,
    reservations: [],
    unassigned: false,
  },
  needs: { items: [], kind: "items", pools: [] },
  overdue: false,
  reservations: [stockRow()],
  returnBins: [{ id: 3, path: "WH/A1" }],
  ...over,
});

describe("renderRunSheetDays stock section", () => {
  it("shows leg-scoped stock actions, bulk buttons, unit return bins, and hides external customer names", async () => {
    const html = await renderBody(
      group([
        booking({
          stockLines: [
            stockLine({
              allowedEvents: ["check_out"],
              handover: {
                blockers: [
                  {
                    attendeeIds: [999],
                    day: testDate("2026-06-16"),
                    reason: "claimed",
                    sku: "SPK-1",
                  },
                ],
                broken: false,
                checkedOut: false,
                reservations: [],
                unassigned: false,
              },
              needs: {
                items: [
                  {
                    assigned: 0,
                    id: 5,
                    name: "Stand",
                    quantity: 1,
                    sku: "STD",
                  },
                ],
                kind: "items",
                pools: [{ assigned: 0, id: 6, name: "Mics", quantity: 2 }],
              },
              overdue: true,
              reservations: [
                stockRow({ canCheckOut: false, id: 10, sku: "SPK-1" }),
                stockRow({
                  canCheckOut: false,
                  id: 11,
                  lastDay: testDate("2026-06-15"),
                  sku: "SPK-2",
                }),
                stockRow({
                  id: 12,
                  rawItemStatus: "maintenance",
                  sku: "MNT-1",
                  status: "checked_out",
                  trackingMode: "unit",
                }),
              ],
            }),
            stockLine({
              allowedEvents: ["return"],
              bookingId: 101,
              needs: { kind: "broken" },
              reservations: [
                stockRow({
                  id: 13,
                  quantity: 3,
                  sku: "CBL",
                  status: "checked_out",
                  trackingMode: "bulk",
                }),
                stockRow({
                  id: 14,
                  sku: "AMP",
                  status: "checked_out",
                  trackingMode: "unit",
                }),
              ],
              returnBins: [],
            }),
          ],
        }),
      ]),
    );

    expectIncludesAll(html, [
      "<strong>Stock:</strong>",
      "SPK-1",
      "SPK-2",
      "MNT-1",
      "Under maintenance",
      "STD: 0/1",
      "Mics: 0/2",
      "Cannot show the stock needed for this booking",
      "overdue stock",
      "Return 3 to WH/A1",
      "No bins are in use",
      "This booking has ended.",
      "Not available for checkout today.",
    ]);
    expectExcludesAll(html, [
      "/admin/attendees/",
      "/admin/stock/",
      "Mark lost",
      "Cancel reservation",
      "Check out all",
      "Return all",
    ]);
  });

  it("renders bulk checkout, bulk return, unit return bin selector, and custom stock_skus", async () => {
    const html = await renderBody(
      group([
        booking({
          stockLines: [
            stockLine({
              allowedEvents: ["check_out", "return"],
              reservations: [
                stockRow({ id: 1, sku: "A" }),
                stockRow({
                  id: 2,
                  quantity: 2,
                  sku: "B",
                  trackingMode: "bulk",
                }),
                stockRow({
                  id: 3,
                  quantity: 2,
                  sku: "C",
                  status: "checked_out",
                  trackingMode: "bulk",
                }),
                stockRow({
                  id: 4,
                  quantity: 4,
                  sku: "D",
                  status: "checked_out",
                  trackingMode: "bulk",
                }),
              ],
            }),
          ],
        }),
      ]),
    );
    expectIncludesAll(html, [
      "Check out all (2)",
      "Return all (2)",
      'action="/admin/deliveries/stock"',
    ]);

    const custom = await renderBody(
      group([
        booking({
          stockLines: [
            stockLine({
              reservations: [
                stockRow({ quantity: 3, sku: "CAB" }),
                stockRow({ id: 2, sku: "MIC" }),
              ],
            }),
          ],
        }),
      ]),
      "{% for b in day.bookings %}{{ b.stock_skus }}{% endfor %}",
    );
    expect(custom).toBe("CAB ×3, MIC");

    const unitReturn = await renderBody(
      group([
        booking({
          stockLines: [
            stockLine({
              allowedEvents: ["return"],
              reservations: [
                stockRow({
                  id: 5,
                  sku: "U1",
                  status: "checked_out",
                  trackingMode: "unit",
                }),
              ],
              returnBins: [{ id: 7, path: "WH/B2" }],
            }),
          ],
        }),
      ]),
    );
    expectIncludesAll(unitReturn, [
      "Return bin",
      "WH/B2",
      'value="[7,&quot;WH/B2&quot;]"',
    ]);

    const twoUnitsOut = await renderBody(
      group([
        booking({
          stockLines: [
            stockLine({
              allowedEvents: ["return"],
              reservations: [
                stockRow({
                  id: 5,
                  sku: "U1",
                  status: "checked_out",
                  trackingMode: "unit",
                }),
                stockRow({
                  id: 6,
                  sku: "U2",
                  status: "checked_out",
                  trackingMode: "unit",
                }),
              ],
              returnBins: [{ id: 7, path: "WH/B2" }],
            }),
          ],
        }),
      ]),
    );
    expect(twoUnitsOut).not.toContain(
      t("stock.custody.return_all", { count: "2" }),
    );

    using _ro = withEnv(READ_ONLY_ENV);
    const readOnly = await renderBody(
      group([booking({ stockLines: [stockLine()] })]),
    );
    expect(readOnly).not.toContain('action="/admin/deliveries/stock"');
  });

  it("includes selectedDate hidden field when staff views a filtered date", async () => {
    const html = await renderBody(
      group([booking({ stockLines: [stockLine()] })]),
      "",
      testDate("2026-07-01"),
    );
    expect(html).toContain(
      'name="selectedDate" type="hidden" value="2026-07-01"',
    );
  });
});
