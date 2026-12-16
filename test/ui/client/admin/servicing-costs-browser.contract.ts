import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { Locator } from "#scripts/playwright.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import {
  createServiceEvent,
  recordCost,
  SERVICING_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

const expectFocus = async (control: Locator) => {
  expect(
    await control.evaluate((node) => node === document.activeElement),
  ).toBe(true);
};

describeWithBrowser("service event costs", { db: true }, (contract) => {
  it("edits one of two identical costs, cancels a reversal and then confirms it by keyboard", async () => {
    const { app, api } = await openShop();
    const hall = await addListing(api, { max_attendees: 5, name: "Workshop" });
    const { id } = await createServiceEvent(app, {
      name: "Van repair",
      [`quantity${hall.id}`]: "1",
      startDate: "2099-02-10",
    });
    const cost = {
      amount: "25.00",
      memo: "Tyre",
      targetListingId: "business_cost",
    };
    await recordCost(app, id, cost);
    await recordCost(app, id, cost);

    await contract.withPage(async (page) => {
      await page.goto(`${SERVICING_PATH}/${id}`);
      const rows = page.locator("#servicing-costs tbody tr");
      expect(await rows.count()).toBe(2);
      const rowCostId = (row: Locator) =>
        row.evaluate((node) => node.id.slice("cost-".length));
      const otherId = await rowCostId(rows.first());
      const editId = await rowCostId(rows.last());
      const amount = (costId: string) =>
        page.getByRole("spinbutton", {
          exact: true,
          name: `Amount for Other business cost (Tyre), cost ${costId}`,
        });
      const row = page.locator(`#cost-${editId}`);
      const action = (label: string, costId: string) =>
        page.getByRole("button", {
          exact: true,
          name: `${label} for Other business cost, cost ${costId}`,
        });
      const input = amount(editId);
      expect(await amount(otherId).inputValue()).toBe("25.00");
      await input.press("Control+a");
      await page.keyboard.type("18.50");
      await page.keyboard.press("Tab");
      await expectFocus(action("Save amount", editId));
      await page.keyboard.press("Enter");
      await row.getByText("£18.50", { exact: true }).waitFor();
      expect(await amount(otherId).inputValue()).toBe("25.00");

      const summary = row.locator("summary");
      const confirm = action("Confirm reversal", editId);
      await input.press("Tab");
      await page.keyboard.press("Tab");
      await expectFocus(summary);
      expect(await summary.textContent()).toBe(
        `Reverse cost for Other business cost, cost ${editId}`,
      );
      expect(await confirm.count()).toBe(0);
      await page.keyboard.press("Enter");
      expect(await confirm.isVisible()).toBe(true);
      expect(await row.innerText()).toContain(
        "Warning: This sets the cost of £18.50 for Other business cost to zero. You cannot undo this.",
      );
      await page.keyboard.press("Space");
      expect(await confirm.count()).toBe(0);
      await page.reload();
      expect(await input.inputValue()).toBe("18.50");

      await summary.press("Enter");
      await page.keyboard.press("Tab");
      await expectFocus(confirm);
      await page.keyboard.press("Enter");
      await row.getByText("Reversed", { exact: true }).waitFor();
      expect(
        await row.getByRole("cell", { exact: true, name: "£0" }).count(),
      ).toBe(1);
      expect(await row.locator("form").count()).toBe(0);
      expect(await action("Save amount", otherId).isEnabled()).toBe(true);
      expect(await amount(otherId).inputValue()).toBe("25.00");
    });
  });
});
