import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  createDailyServiceHold,
  SERVICING_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("service event review", { db: true }, (contract) => {
  it("shows the old dates but keeps the saved dates on the proposed hold", async () => {
    const { id, move, quantity } = await createDailyServiceHold();
    await contract.withPage(async (page) => {
      await page.goto(`${SERVICING_PATH}/${id}`);
      const field = (name: string) => page.locator(`input[name="${name}"]`);
      // single-assignment-ignore: Playwright edits the visible field
      await field(quantity).fill("3");
      expect((await move()).status).toBe(303);
      await page
        .getByRole("button", { name: t("servicing.action.save_event") })
        .click();
      await page.getByText(t("servicing.draft_dates")).waitFor();
      expect(await field(quantity).inputValue()).toBe("3");
      expect(await field("startDate").inputValue()).toBe("2099-07-20");
      expect(await field("dayCount").inputValue()).toBe("3");
      expect(await field("servicingRevision").isChecked()).toBe(false);
    });
  });
});
