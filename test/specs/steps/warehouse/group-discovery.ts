import { expect } from "@std/expect";
import { t } from "#i18n";
import { recordPanel } from "#test/blackbox/record-pages.ts";
import { openCustomerStockTab } from "#test/specs/steps/warehouse/allocations.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Then } from "#test-utils/cucumber.ts";

Then(
  "the plan includes {string}, {string} and {string}",
  function (this: TicketsWorld, first: string, second: string, third: string) {
    const plans = recordPanel(
      scenarioBrowser(this).page,
      t("stock.plan.heading"),
    );
    const rows = plans.querySelectorAll('li[id^="plan-booking-"]');
    expect(rows).toHaveLength(3);
    expectIncludesAll(plans.textContent ?? "", [first, second, third]);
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
    for (const name of [first, second, third]) {
      const customer = await openCustomerStockTab(this, name);
      expectIncludesAll(customer.pageText, [
        t("stock.allocation_status.reserved"),
        t("stock.allocation.requirement_progress", {
          allocated: 1,
          name: pool,
          required: 1,
        }),
      ]);
    }
  },
);
