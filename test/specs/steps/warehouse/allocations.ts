import { expect } from "@std/expect";
import { FakeTime } from "@std/testing/time";
import { lazyRef } from "#fp";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  recordFacts,
  recordPanel,
  recordRows,
} from "#test/blackbox/record-pages.ts";
import {
  openAdminPage,
  resetScenarioBrowser,
  scenarioBrowser,
} from "#test/specs/support/browser.ts";
import { organiserAddsBooking } from "#test/specs/support/by-hand.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import { putsOnSaleByTheDay } from "#test/specs/support/listings.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { setTestSession } from "#test-utils/internal.ts";
import { loginAsAdmin } from "#test-utils/session.ts";
import {
  cellText,
  findLinkByText,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import {
  type SelectedForm,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

Given(
  "the owner creates a stock pool named {string}",
  async function (this: TicketsWorld, name: string) {
    const browser = await openWarehouse(this, "Pools", "Add pool");
    await browser.submitForm({ name }, "Create pool");
  },
);

Given(
  "the owner adds a daily hire listing named {string}",
  async function (this: TicketsWorld, name: string) {
    await putsOnSaleByTheDay(this, name, {
      maxAttendees: 10,
      maxQuantity: 5,
    });
  },
);

export const openCustomerStockTab = async (
  world: TicketsWorld,
  customerName: string,
) => {
  const browser = await openAdminPage(world, "/admin/attendees");
  await browser.clickLink(customerName);
  await browser.clickLink("Stock");
  return browser;
};

Given(
  "the owner records a daily booking on {string} for {string} on {string}",
  async function (
    this: TicketsWorld,
    listingName: string,
    customerName: string,
    date: string,
  ) {
    await organiserAddsBooking(this, listingName, {
      day: date,
      email: `${customerName.toLowerCase()}@example.test`,
      who: customerName,
    });
  },
);

const [currentClock, setCurrentClock] = lazyRef<FakeTime | null>(() => null);

const restoreScenarioClock = (clock?: FakeTime): void => {
  const active = currentClock();
  if (active !== null && (clock === undefined || active === clock)) {
    active.restore();
    setCurrentClock(null);
  }
};

const setScenarioDate = async (
  world: TicketsWorld,
  date: string,
): Promise<void> => {
  restoreScenarioClock();
  const clock = new FakeTime(`${date}T10:00:00.000Z`);
  setCurrentClock(clock);
  // single-assignment-ignore: register FakeTime restore on scenario cleanup
  world.cleanup.add(() => {
    restoreScenarioClock(clock);
  });
  resetScenarioBrowser(world);
  setTestSession(await loginAsAdmin());
};

Given("the site date is {string}", function (this: TicketsWorld, date: string) {
  return setScenarioDate(this, date);
});

When(
  "the site date becomes {string}",
  function (this: TicketsWorld, date: string) {
    return setScenarioDate(this, date);
  },
);

export const assignFromCustomerTab = async (
  world: TicketsWorld,
  sku: string,
  customerName: string,
  button: string,
  status: "reserved" | "checked_out",
  quantity = "1",
) => {
  const browser = await openCustomerStockTab(world, customerName);
  const selected = browser.selectForm(button, ["stockItemId"]);
  const item = requireValue(
    choicesOffered(selected.form, "stockItemId").find(({ label }) =>
      label.includes(sku),
    ),
    `The stock picker does not offer ${sku}`,
  );
  await browser.sendSelectedForm(selected, {
    quantity,
    status,
    stockItemId: item.value,
  });
};

When(
  "the owner reserves {string} for customer {string}",
  function (this: TicketsWorld, sku: string, customerName: string) {
    return assignFromCustomerTab(
      this,
      sku,
      customerName,
      "Reserve",
      "reserved",
    );
  },
);

When(
  "the owner checks out {string} now for customer {string}",
  function (this: TicketsWorld, sku: string, customerName: string) {
    return assignFromCustomerTab(
      this,
      sku,
      customerName,
      t("stock.allocation.checkout_now_action"),
      "checked_out",
    );
  },
);

When(
  "the owner moves {string} on customer {string} with {string}",
  async function (
    this: TicketsWorld,
    sku: string,
    customerName: string,
    button: string,
  ) {
    const browser = await openCustomerStockTab(this, customerName);
    const match = requireValue(
      recordRows(browser.page).find(({ cells }) =>
        cells.some((cell) => cellText(cell).includes(sku)),
      ),
      `The customer stock page does not show ${sku}`,
    );
    await browser.sendSelectedForm(selectForm(match.row, button), {});
  },
);

When(
  "the owner opens stock item {string}",
  async function (this: TicketsWorld, name: string) {
    await openWarehouse(this, name);
  },
);

const forecastStatusOnDay = (
  page: Parameters<typeof recordPanel>[0],
  day: string,
  resourceName: string,
): string | undefined => {
  const panel = recordPanel(page, formatDateLabel(day));
  const rows = recordRows(panel).map(({ cells }) => cells.map(cellText));
  return rows.find(([name]) => name?.includes(resourceName))?.at(-1);
};

Then(
  "the stock forecast from {string} to {string} shows {string} as {string} on both days",
  async function (
    this: TicketsWorld,
    from: string,
    to: string,
    poolName: string,
    status: string,
  ) {
    const browser = await openAdminPage(
      this,
      `/admin/stock/forecast?from=${from}&to=${to}`,
    );
    for (const day of [from, to]) {
      expect(forecastStatusOnDay(browser.page, day, poolName), day).toBe(
        status,
      );
    }
  },
);

Given(
  "the owner holds {int} of {string} for {string} through {string}",
  async function (
    this: TicketsWorld,
    quantity: number,
    item: string,
    heldFor: string,
    lastDay: string,
  ) {
    const browser = await openWarehouse(this, item);
    await browser.submitForm(
      {
        heldFor,
        lastDay,
        ...(quantity === 1 ? {} : { quantity: String(quantity) }),
      },
      t("stock.hold.review"),
    );
    expectIncludesAll(browser.pageText, [
      t("stock.hold.confirm", { name: heldFor, quantity }),
      t("stock.hold.ends", { day: formatDateLabel(lastDay) }),
    ]);
    await browser.submitForm({}, t("stock.hold.create"));
    const panel = recordPanel(browser.page, t("stock.hold.heading"));
    expect(pageText(panel)).toContain(heldFor);
  },
);

Then(
  "{string} shows {int} held and {int} free today",
  async function (
    this: TicketsWorld,
    item: string,
    held: number,
    free: number,
  ) {
    const browser = await openWarehouse(this, item);
    const panel = recordPanel(browser.page, t("stock.hold.heading"));
    expect(pageText(panel)).toContain(t("stock.hold.totals", { free, held }));
  },
);

const transferHold = (succeeds: boolean) =>
  async function (
    this: TicketsWorld,
    heldFor: string,
    sku: string,
    customer: string,
  ) {
    const browser = await openCustomerStockTab(this, customer);
    const match = requireValue(
      recordRows(browser.page).find(({ cells }) => {
        const values = cells.map(cellText);
        return values.includes(sku) && values.includes(heldFor);
      }),
      `No hold on ${sku} for ${heldFor}`,
    );
    const link = requireValue(
      findLinkByText(match.row, t("stock.allocation.transfer_hold_action")),
      `No transfer for ${heldFor}`,
    );
    await browser.visit(link.href);
    expectIncludesAll(browser.pageText, [sku, heldFor, customer]);
    await browser.submitForm({}, t("stock.allocation.transfer_hold_confirm"));
    if (succeeds) {
      expect(browser.pageText).toContain(
        t("stock.allocation.success.transferred"),
      );
    }
  };

Then(
  "customer {string} cannot ordinarily assign {string}",
  async function (this: TicketsWorld, customerName: string, sku: string) {
    const browser = await openCustomerStockTab(this, customerName);
    const hasSelect = browser.currentHtml.includes('name="stockItemId"');
    if (hasSelect) {
      const choices = choicesOffered(browser.currentHtml, "stockItemId");
      expect(choices.some(({ label }) => label.includes(sku))).toBe(false);
    }
    expect(browser.pageText).toContain(
      t("stock.allocation.manual_holds_heading"),
    );
    expect(browser.pageText).toContain(sku);
  },
);

When(
  "the owner tries to transfer the hold for {string} on {string} to customer {string}",
  transferHold(false),
);

When(
  "the owner transfers the hold for {string} on {string} to customer {string}",
  transferHold(true),
);

Then(
  "the transfer is refused for {string} and {string} stays held for {string}",
  async function (
    this: TicketsWorld,
    accessorySku: string,
    itemName: string,
    heldFor: string,
  ) {
    expect(scenarioBrowser(this).pageText).toContain(accessorySku);
    const browser = await openWarehouse(this, itemName);
    expect(recordFacts(browser.page).Status).toBe("Available");
    const panel = recordPanel(browser.page, t("stock.hold.heading"));
    expectIncludesAll(pageText(panel), [
      heldFor,
      t("stock.hold.totals", { free: 0, held: 1 }),
    ]);
  },
);

Then(
  "the page shows conflict day {string} and {string} stays {string}",
  async function (
    this: TicketsWorld,
    day: string,
    itemName: string,
    status: string,
  ) {
    expect(scenarioBrowser(this).pageText).toContain(day);
    const browser = await openWarehouse(this, itemName);
    expect(recordFacts(browser.page).Status).toBe(status);
  },
);

const pickerOffersSku = async (
  world: TicketsWorld,
  customerName: string,
  sku: string,
): Promise<boolean> => {
  const browser = await openCustomerStockTab(world, customerName);
  if (!browser.currentHtml.includes('name="stockItemId"')) return false;
  return choicesOffered(browser.currentHtml, "stockItemId").some(({ label }) =>
    label.includes(sku),
  );
};

Then(
  "the stock picker for customer {string} does not offer {string}",
  async function (this: TicketsWorld, customerName: string, sku: string) {
    expect(await pickerOffersSku(this, customerName, sku)).toBe(false);
  },
);

Then(
  "the stock picker for customer {string} offers {string}",
  async function (this: TicketsWorld, customerName: string, sku: string) {
    expect(await pickerOffersSku(this, customerName, sku)).toBe(true);
  },
);

Then(
  "the stock forecast on {string} shows {string} as {string}",
  async function (
    this: TicketsWorld,
    day: string,
    resourceName: string,
    status: string,
  ) {
    const browser = await openAdminPage(
      this,
      `/admin/stock/forecast?from=${day}&to=${day}`,
    );
    expect(forecastStatusOnDay(browser.page, day, resourceName), day).toBe(
      status,
    );
  },
);

const [savedPlanForm, setSavedPlanForm] = lazyRef<SelectedForm | null>(
  () => null,
);

Given(
  "the owner adds a {string}-day hire listing named {string}",
  async function (this: TicketsWorld, days: string, name: string) {
    await putsOnSaleByTheDay(this, name, {
      durationDays: Number(days),
      maxAttendees: 10,
      maxQuantity: 5,
    });
  },
);

When(
  "the owner opens the suggested stock plan on {string}",
  async function (this: TicketsWorld, day: string) {
    const browser = await openAdminPage(
      this,
      `/admin/stock/forecast?from=${day}&to=${day}`,
    );
    setSavedPlanForm(browser.selectForm(t("stock.plan.approve_action")));
  },
);

export const planBookingRowText = (
  planPanel: ReturnType<typeof recordPanel>,
  customer: string,
): string =>
  requireValue(
    [...planPanel.querySelectorAll('li[id^="plan-booking-"]')].find((el) =>
      el.textContent?.includes(customer),
    ),
    `No plan row for ${customer}`,
  ).textContent ?? "";

Then(
  "the suggested plan proposes {string} for {string} and {string} for {string}",
  function (
    this: TicketsWorld,
    firstSku: string,
    firstCustomer: string,
    secondSku: string,
    secondCustomer: string,
  ) {
    const planPanel = recordPanel(
      scenarioBrowser(this).page,
      t("stock.plan.heading"),
    );
    expect(planBookingRowText(planPanel, firstCustomer)).toContain(firstSku);
    expect(planBookingRowText(planPanel, secondCustomer)).toContain(secondSku);
  },
);

const assertNoAssignedStock = async (
  world: TicketsWorld,
  customers: readonly string[],
) => {
  for (const customer of customers) {
    const browser = await openCustomerStockTab(world, customer);
    expect(browser.pageText).toContain(t("stock.allocation.none_for_line"));
  }
};

Then(
  "neither {string} nor {string} has assigned stock yet",
  function (this: TicketsWorld, firstCustomer: string, secondCustomer: string) {
    return assertNoAssignedStock(this, [firstCustomer, secondCustomer]);
  },
);

When(
  "the owner submits the previously opened stock plan approval",
  async function (this: TicketsWorld) {
    const form = requireValue(savedPlanForm(), "No stock plan form was opened");
    await scenarioBrowser(this).sendSelectedForm(form, {});
  },
);

Then(
  "the stale plan approval is refused and neither {string} nor {string} has assigned stock",
  async function (
    this: TicketsWorld,
    firstCustomer: string,
    secondCustomer: string,
  ) {
    expect(scenarioBrowser(this).pageText).toContain(
      t("stock.plan.error.changed"),
    );
    await assertNoAssignedStock(this, [firstCustomer, secondCustomer]);
  },
);
