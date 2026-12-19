import { expect } from "@std/expect";
import { mapSequential } from "#fp";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { recordPanel, recordRows } from "#test/blackbox/record-pages.ts";
import {
  openCustomerStockTab,
  planBookingRowText,
} from "#test/specs/steps/warehouse/allocations.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Then, When } from "#test-utils/cucumber.ts";
import { cellText } from "#test-utils/test-browser/parsing.ts";

Then(
  "the plan includes {string}, {string} and {string}",
  function (this: TicketsWorld, first: string, second: string, third: string) {
    const plans = recordPanel(
      scenarioBrowser(this).page,
      t("stock.plan.heading"),
    );
    expect(plans.querySelectorAll(".plan-group")).toHaveLength(1);
    const rows = plans.querySelectorAll('li[id^="plan-booking-"]');
    expect(rows).toHaveLength(3);
    for (const customer of [first, second, third]) {
      expect(planBookingRowText(plans, customer)).toContain(customer);
    }
  },
);

Then(
  "{string}, {string} and {string} each have one reservation from {string}",
  async function (
    this: TicketsWorld,
    first: string,
    second: string,
    third: string,
    pool: string,
  ) {
    expect(scenarioBrowser(this).pageText).toContain(
      t("stock.plan.success.approved"),
    );
    const assignedItems = await mapSequential(async (name: string) => {
      const customer = await openCustomerStockTab(this, name);
      expect(customer.pageText).toContain(
        t("stock.allocation.requirement_progress", {
          allocated: 1,
          name: pool,
          required: 1,
        }),
      );
      const rows = recordRows(customer.page);
      expect(rows).toHaveLength(1);
      const cells = requireValue(rows[0], `No stock row for ${name}`).cells.map(
        cellText,
      );
      expect(cells).toContain(t("stock.allocation_status.reserved"));
      expect(cells).toContain("1");
      return requireValue(cells[0], `Missing stock item cell for ${name}`);
    })([first, second, third]);
    // The overlapping middle order cannot share a tent with either neighbour.
    expect(assignedItems[1]).not.toBe(assignedItems[0]);
    expect(assignedItems[1]).not.toBe(assignedItems[2]);
  },
);

When(
  "the owner checks why {string} cannot leave with {string}",
  async function (this: TicketsWorld, sku: string, name: string) {
    const customer = await openCustomerStockTab(this, name);
    expect(customer.pageText).toContain(t("stock.handover.blocked"));
    const match = requireValue(
      recordRows(customer.page).find(
        ({ cells }) =>
          cells.some((cell) => cellText(cell).includes(sku)) &&
          cells.map(cellText).includes(t("stock.allocation_status.reserved")),
      ),
      `Missing assignment for ${sku}`,
    );
    expect(
      match.row.querySelector('[name="event"][value="check_out"]'),
    ).toBeNull();
    expect(match.cells.map(cellText)).toContain(
      t("stock.allocation_status.reserved"),
    );
  },
);

Then(
  "the handover for {string} shows {string}",
  async function (this: TicketsWorld, name: string, label: string) {
    const customer = await openCustomerStockTab(this, name);
    expect(customer.pageText).toContain(label);
    if (label === t("stock.handover.partial")) {
      expect(customer.pageText).not.toContain(t("stock.handover.ready"));
      expect(customer.pageText).toContain(
        t("stock.handover.remaining", { count: 2, sku: "CBL-W" }),
      );
    }
  },
);
