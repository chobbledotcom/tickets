import { expect } from "@std/expect";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import {
  LEDGER_PATH,
  SERVICING_NEW_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { copyFrom } from "#test/specs/support/copy.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import {
  fillInAndSend,
  fillSelectedAndSend,
} from "#test/specs/support/form-controls.ts";
import {
  expectServiceLinks,
  servicePage,
  servicingCopy,
} from "#test/specs/support/service-work.ts";
import {
  requiredWorldValue,
  step,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { enableFeature } from "#test-utils/settings.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";
import {
  eventPath,
  heldListingId,
  openSecondTab,
  sendFirstTab,
} from "./servicing-tabs.ts";

const RECORD = "Record service event cost";
const SAVE_AMOUNT = "Save amount";
const TARGET = "targetListingId";
const ROOM = "Room A";
const BUSINESS = "Other business cost";
const OTHER_COSTS = `${LEDGER_PATH}?scope=business_cost`;
const ledgerCopy = copyFrom("ledger");

const openMoney = async (world: TicketsWorld, path = LEDGER_PATH) => {
  await enableFeature("money");
  const browser = await servicePage(world, path);
  const scope = await ledgerCopy("admin.ledger.filter.scope");
  const filter = pageRegion(
    browser.page,
    `select[aria-label="${scope}"]`,
    scope,
  );
  expect(pageText(filter)).toContain("Other business costs");
  return browser;
};

const costLink = (writable: boolean) =>
  step(async (world) => {
    const browser = await openMoney(world);
    const label = await ledgerCopy("admin.ledger.record_business_cost");
    expect(browser.findLink(label)).toBe(writable ? SERVICING_NEW_PATH : null);
    if (writable) {
      expect(await browser.statusOf(SERVICING_NEW_PATH)).toBe(200);
    } else {
      expectServiceLinks(browser, SERVICING_NEW_PATH, 0);
    }
  });

Given(
  "Money offers a link to record a service or business cost",
  costLink(true),
);

Then(
  "Money offers no link to record a service or business cost",
  costLink(false),
);

const newCostForm = async (world: TicketsWorld) => {
  const browser = await servicePage(world, eventPath(world));
  return browser.selectForm(RECORD);
};

When(
  "the organiser opens Money out for Boiler Service",
  step(async (world) => {
    const selected = await newCostForm(world);
    expect(pageText(selected.form)).toContain(
      await servicingCopy("servicing.money_out"),
    );
  }),
);

Then(
  "Charge to requires a choice between Room A and Other business cost",
  step(async (world) => {
    const { form } = scenarioBrowser(world).selectForm(RECORD);
    const chooser = pageRegion(form, `select[name="${TARGET}"]`, "Charge to");
    expect(chooser.hasAttribute("required")).toBe(true);
    expect(
      new URLSearchParams(extractFormEntries(form)).getAll(TARGET),
    ).toEqual([""]);
    expect(choicesOffered(form, TARGET)).toEqual([
      {
        label: await servicingCopy("servicing.field.choose_destination"),
        value: "",
      },
      { label: ROOM, value: String(heldListingId(world)) },
      { label: BUSINESS, value: "business_cost" },
    ]);
  }),
);

const charge = async (
  world: TicketsWorld,
  amount: string,
  memo: string,
  destination?: string,
) => {
  const selected = await newCostForm(world);
  const { form } = selected;
  const fields = { amount, memo };
  const browser = scenarioBrowser(world);
  if (destination) {
    const choices = choicesOffered(form, TARGET);
    const choice = choices.find(({ label }) => label === destination);
    await fillSelectedAndSend(browser, selected, {
      ...fields,
      [TARGET]: requiredWorldValue(choice, destination).value,
    });
  } else {
    expect(form.querySelector(`select[name="${TARGET}"]`)).toBeNull();
    const fixed = pageRegion(
      form,
      `input[type="hidden"][name="${TARGET}"]`,
      "Other business cost",
    );
    expect(fixed.getAttribute("value")).toBe("business_cost");
    expect(pageText(form)).toContain("Charge to: Other business cost");
    await fillSelectedAndSend(browser, selected, fields);
  }
  const receipt = await servicingCopy("servicing.success.cost_recorded", {
    amount: `£${amount}`,
    date: destination ? "Wednesday 1 July 2099" : "Monday 6 July 2099",
    destination: destination ?? BUSINESS,
  });
  expect(browser.pageText).toContain(receipt);
};

When(
  "the organiser charges £90 to Room A for Boiler Service",
  step((world) => charge(world, "90", "Boiler part", ROOM)),
);

Then(
  "Money shows the Room A cost on 1 July 2099",
  step(async (world) => {
    const path = `${LEDGER_PATH}?listing=${heldListingId(world)}&from=2099-07-01&to=2099-07-01`;
    const ledger = await openMoney(world, path);
    expectIncludesAll(ledger.pageText, [
      "2099-07-01 00:00",
      "Service event cost added for Room A",
      "Service event costs −£90",
    ]);
  }),
);

When(
  "the organiser records the £90 again as Other business cost",
  step((world) => charge(world, "90", "Boiler part", BUSINESS)),
);

When(
  "the organiser records £55 for Van MOT without a choice of listing",
  step((world) => charge(world, "55", "MOT test fee")),
);

const costRow = async (
  world: TicketsWorld,
  destination: string,
  amount: string,
  note: string,
) => {
  const { page } = await servicePage(world, eventPath(world));
  const costs = pageRegion(page, "#servicing-costs", "service event costs");
  const entries = recordRows(costs).filter(
    ({ cells }) => cells[0]?.textContent === destination,
  );
  expect(entries).toHaveLength(1);
  const { cells, row } = requiredWorldValue(entries[0], destination);
  expect(cells.slice(2, 4).map(pageText)).toEqual([amount, note]);
  return row;
};

Then(
  "the service event page shows the recorded cost",
  step(async (world) => {
    leaveEvidencePage(world, ["maintenance-cost-on-a-room"], eventPath(world));
    await costRow(world, ROOM, "£90", "Boiler part");
  }),
);

Then(
  "the service event page shows the other business cost",
  step(async (world) => {
    await costRow(world, BUSINESS, "£55", "MOT test fee");
  }),
);

When(
  "the organiser changes the cost to £75",
  step(async (world) => {
    const browser = scenarioBrowser(world);
    await fillInAndSend(browser, { amount: "75" }, SAVE_AMOUNT);
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.cost_updated"),
    );
  }),
);

const expectCostTotal = async (
  world: TicketsWorld,
  account: string,
  name: string,
  amount: string,
) => {
  await enableFeature("money");
  const statement = await servicePage(world, `${LEDGER_PATH}/${account}`);
  const balance = pageRegion(statement.page, ".ledger-balance", "cost total");
  expectIncludesAll(pageText(balance), [
    name,
    await ledgerCopy("admin.ledger.total_costs", { amount }),
  ]);
};

const expectRoomTotal = (world: TicketsWorld, amount: string) =>
  expectCostTotal(world, `cost/${heldListingId(world)}`, ROOM, amount);

Then(
  "Money shows a cost of £75 for Room A",
  step(async (world) => {
    await costRow(world, ROOM, "£75", "Boiler part");
    await expectRoomTotal(world, "£75");
  }),
);

When(
  "the organiser confirms the reversal of the Room A cost in a second tab",
  step(async (world) => {
    const browser = await openSecondTab(world);
    const warning = await servicingCopy("servicing.reverse_warning", {
      amount: "£90",
      destination: ROOM,
    });
    expect(browser.pageText).toContain(warning);
    await fillInAndSend(
      browser,
      {},
      await servicingCopy("servicing.action.confirm_reversal"),
    );
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.cost_reversed"),
    );
  }),
);

When(
  "the organiser tries to change the amount in the first tab",
  step((world) => sendFirstTab(world, SAVE_AMOUNT, { amount: "75" })),
);

Then(
  "the site tells the organiser to record a new cost instead",
  step(async (world) => {
    expect(scenarioBrowser(world).pageText).toContain(
      await servicingCopy("servicing.error.cost_reversed"),
    );
  }),
);

Then(
  "the Room A cost stays at £0 with no option to change it",
  step(async (world) => {
    const row = await costRow(world, ROOM, "£0", "Boiler part");
    expect(pageText(row)).toContain(
      await servicingCopy("servicing.cost_reversed_badge"),
    );
    expect(row.querySelector("form")).toBeNull();
    await expectRoomTotal(world, "£0");
  }),
);

Then(
  "Money shows £{int} under Other business costs for {string}",
  step(async (world, amount: number, name: string) => {
    const ledger = await openMoney(world, OTHER_COSTS);
    expect(ledger.findLink(name)).toBe(eventPath(world));
    expect(ledger.pageText).toContain(`−£${amount}`);
    await expectCostTotal(
      world,
      `business_cost/${world.servicingEventId}`,
      name,
      `£${amount}`,
    );
  }),
);

Then(
  "Money still shows £55 under the deleted service event number",
  step(async (world) => {
    const path = eventPath(world);
    const ledger = await openMoney(world, OTHER_COSTS);
    const fallback = await ledgerCopy("admin.ledger.fallback.business_cost", {
      id: world.servicingEventId,
    });
    expectIncludesAll(ledger.pageText, [fallback, "−£55"]);
    expectServiceLinks(ledger, path, 0);
  }),
);
