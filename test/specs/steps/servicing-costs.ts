import { expect } from "@std/expect";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { copyFrom } from "#test/specs/support/copy.ts";
import { choicesOffered } from "#test/specs/support/form-controls/reading.ts";
import {
  fillInAndSend,
  fillSelectedAndSend,
} from "#test/specs/support/form-controls.ts";
import { servicingCopy } from "#test/specs/support/service-work.ts";
import {
  requiredWorldValue,
  step,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Then, When } from "#test-utils/cucumber.ts";
import { renderAdminPage } from "#test-utils/servicing.ts";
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
const OTHER_COSTS = "/admin/ledger?scope=business_cost";
const ledgerCopy = copyFrom("ledger");

const newCostForm = async (world: TicketsWorld) => {
  const browser = await openAdminPage(world, eventPath(world));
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
    const path = `/admin/ledger?listing=${heldListingId(world)}&from=2099-07-01&to=2099-07-01`;
    const ledger = await openAdminPage(world, path);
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
  const page = await renderAdminPage(eventPath(world));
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

const expectRoomTotal = async (world: TicketsWorld, amount: string) => {
  const page = await renderAdminPage(
    `/admin/ledger/cost/${heldListingId(world)}`,
  );
  expectIncludesAll(page, [
    ROOM,
    await ledgerCopy("admin.ledger.total_costs", { amount }),
  ]);
};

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
    expectIncludesAll(await renderAdminPage(OTHER_COSTS), [
      "Other business costs",
      `href="${eventPath(world)}"`,
      name,
      `−£${amount}`,
    ]);
    const statement = await renderAdminPage(
      `/admin/ledger/business_cost/${world.servicingEventId}`,
    );
    expectIncludesAll(statement, [
      name,
      await ledgerCopy("admin.ledger.total_costs", { amount: `£${amount}` }),
    ]);
  }),
);

Then(
  "Money still shows £55 under the deleted service event number",
  step(async (world) => {
    const path = eventPath(world);
    expect(await scenarioBrowser(world).statusOf(path)).toBe(404);
    const page = await renderAdminPage(OTHER_COSTS);
    const fallback = await ledgerCopy("admin.ledger.fallback.business_cost", {
      id: world.servicingEventId,
    });
    expectIncludesAll(page, [fallback, "−£55"]);
    expect(page).not.toContain(`href="${path}"`);
  }),
);
