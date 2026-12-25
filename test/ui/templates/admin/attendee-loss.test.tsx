import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { LossPagePreview } from "#db/stock/loss.ts";
import { t } from "#i18n";
import type { DateString } from "#shared/validation/date-string.ts";
import { lossReview } from "#templates/admin/attendee-loss.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";

const d = (value: string) => value as DateString;

describe("lossReview", () => {
  beforeAll(setupAdminPageTest);

  it("labels undated, open-ended, and bounded shortage ranges", () => {
    const html = String(
      lossReview(
        {
          back: "/admin/attendees/1/stock",
          path: "/admin/attendees/1/stock",
          view: "",
        },
        {
          affectedHolds: [],
          affectedOrders: [],
          affectedRanges: [
            {
              afterShortage: 1,
              beforeShortage: 0,
              demand: 2,
              firstDay: null,
              lastDay: null,
            },
            {
              afterShortage: 1,
              beforeShortage: 0,
              demand: 2,
              firstDay: d("2026-12-21"),
              lastDay: null,
            },
            {
              afterShortage: 2,
              beforeShortage: 0,
              demand: 3,
              firstDay: d("2026-12-19"),
              lastDay: d("2026-12-20"),
            },
          ],
          afterSupply: 1,
          beforeSupply: 3,
          bookingId: 1,
          itemName: "XLR Cables",
          lostQuantity: 2,
          pastOrders: [],
          previewToken:
            "vGl8yyfYgX3DSv69jIQFQ/6mGAvE50i00UaypYZn0rA=" as LossPagePreview["previewToken"],
          reservationId: 1,
          revision: 1,
          sku: "CBL-1",
          stockItemId: 1,
          trackingMode: "bulk",
          undatedOrders: [],
        },
      ),
    );
    expect(html).toContain(t("stock.booking.no_date"));
    expect(html).toContain(
      t("stock.loss.from_day", { day: "Monday 21 December 2026" }),
    );
    expect(html).toContain("19–20 December 2026");
  });
});
