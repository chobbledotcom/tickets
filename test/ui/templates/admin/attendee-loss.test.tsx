import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { LossPagePreview } from "#db/stock/loss.ts";
import { t } from "#i18n";
import type { DateString } from "#shared/validation/date-string.ts";
import { lossReview } from "#templates/admin/attendee-loss.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";

const d = (value: string) => value as DateString;

const basePreview = (
  overrides: Partial<LossPagePreview> = {},
): LossPagePreview => ({
  affectedHolds: [],
  affectedOrders: [],
  affectedRanges: [],
  afterSupply: 1,
  beforeSupply: 3,
  booking: {
    date: "",
    endAt: "2026-12-18T00:00:00.000Z",
    listingName: "Cable Hire",
    startAt: "2026-12-16T00:00:00.000Z",
  },
  bookingId: 1,
  itemName: "XLR Cables",
  lostQuantity: 2,
  pastOrders: [],
  previewToken:
    "vGl8yyfYgX3DSv69jIQFQ/6mGAvE50i00UaypYZn0rA=" as LossPagePreview["previewToken"],
  reservationId: 1,
  revision: 1,
  sku: "CBL-1",
  stockItemId: 7,
  trackingMode: "bulk",
  undatedOrders: [],
  ...overrides,
});

const ctx = {
  back: "/admin/attendees/1/stock",
  path: "/admin/attendees/1/stock",
  view: "",
};

describe("lossReview", () => {
  beforeAll(setupAdminPageTest);

  it("labels undated, open-ended, and bounded ranges with inline shortage text and holds", () => {
    const html = String(
      lossReview(
        ctx,
        basePreview({
          affectedHolds: [
            {
              firstDay: d("2026-12-16"),
              heldFor: "Private choir",
              lastDay: d("2026-12-20"),
              quantity: 1,
            },
          ],
          affectedOrders: [
            {
              attendeeId: 2,
              attendeeName: "Eve Active",
              date: "",
              endAt: "2027-01-02T00:00:00.000Z",
              listingName: "Cable Hire",
              quantity: 1,
              startAt: "2026-12-27T00:00:00.000Z",
              status: "checked_out",
            },
            {
              attendeeId: 3,
              attendeeName: "Carol Future",
              date: "",
              endAt: "2027-01-01T00:00:00.000Z",
              listingName: "Cable Hire",
              quantity: 2,
              startAt: "2026-12-30T00:00:00.000Z",
              status: "reserved",
            },
          ],
          affectedRanges: [
            {
              afterShortage: 1,
              beforeShortage: 0,
              demand: 2,
              firstDay: null,
              lastDay: null,
            },
            {
              afterShortage: 2,
              beforeShortage: 1,
              demand: 3,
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
        }),
      ),
    );
    expect(html).toContain("Cable Hire");
    expect(html).toContain("16-17 Dec 26");
    expect(html).toContain('class="warning"');
    expect(html).toContain(
      t("stock.loss.bulk_summary", {
        count: 2,
        name: "XLR Cables",
        sku: "CBL-1",
      }),
    );
    expect(html).toContain(
      t("stock.loss.bulk_impact", {
        current: 3,
        remaining: 1,
        sku: "CBL-1",
      }),
    );
    expect(html).toContain(t("stock.booking.no_date"));
    expect(html).toContain(
      'From <time datetime="2026-12-21" title="Monday 21st of December 2026">21 Dec 26</time> onwards',
    );
    expect(html).toContain(
      '<span title="Saturday 19th of December 2026 to Sunday 20th of December 2026">19-20 Dec 26</span>',
    );
    expect(html).toContain("2 needed, 1 left (short by 1)");
    expect(html).toContain("3 needed, 1 left (short by 2, up from 1)");
    expect(html).toContain(
      '<a href="/admin/stock/items/7#holds">Private choir</a>: ×1 (',
    );
    expect(html).toContain("16-20 Dec 26");
    expect(html).toContain(
      '<a href="/admin/attendees/3/stock">Carol Future</a>: Cable Hire ×2 (<span title="Wednesday 30th of December 2026 to Thursday 31st of December 2026">30-31 Dec 26</span>)',
    );
    expect(html).toContain(
      '<a href="/admin/attendees/2/stock">Eve Active</a>: Cable Hire ×1 (<span title="Sunday 27th of December 2026 to Friday 1st of January 2027">27 Dec 26 - 1 Jan 27</span>) · Checked out',
    );
    expect(html).not.toContain(" — ");
    expect(html).toContain("#alert-triangle");
    expect(html).not.toContain("Hold #");
    expect(html).not.toContain("Booking #");
    expect(html).not.toContain("#trash-2");
  });

  it("uses unit summary and recovery copy without quantity multiplier", () => {
    const html = String(
      lossReview(
        ctx,
        basePreview({
          afterSupply: 0,
          beforeSupply: 1,
          itemName: "Stage Mic",
          lostQuantity: 1,
          sku: "MIC-1",
          trackingMode: "unit",
        }),
      ),
    );
    expect(html).toContain(
      t("stock.loss.unit_summary", { name: "Stage Mic", sku: "MIC-1" }),
    );
    expect(html).toContain(t("stock.loss.unit_impact"));
    expect(html).not.toContain("× 1");
  });
});
