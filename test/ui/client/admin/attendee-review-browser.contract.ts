import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { openBareApiShop } from "#test/blackbox/settings.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("attendee edit review", { db: true }, (contract) => {
  it("keeps the newer quantity after staff correct a name in an old tab", async () => {
    const { api } = await openBareApiShop();
    const title = "Stage hire";
    const listing = await addListing(api, {
      max_attendees: 10,
      max_quantity: 5,
      name: title,
    });
    const id = await addBooking(api, listing, { name: "Sam", quantity: 1 });
    const edit = `/admin/attendees/${id}/edit`;
    await contract.withPage(async (old) => {
      const other = await old.context().newPage();
      const quantity = t("attendee_form.qty_aria", { title });
      const save = { name: t("attendee_form.save") };
      await old.goto(edit);
      await other.goto(edit);
      // single-assignment-ignore: Playwright types in a form field.
      await other.getByLabel(quantity).fill("2");
      await other.getByRole("button", save).click();
      await other
        .getByText(t("attendee_form.saved_updated", { value: "Sam" }))
        .first()
        .waitFor();
      await other.goto(edit);
      expect(await other.getByLabel(quantity).inputValue()).toBe("2");
      const name = old.locator("input#name");
      // single-assignment-ignore: Playwright types in a form field.
      await name.fill("   ");
      await old.getByRole("button", save).click();
      await old.getByText(t("error.name_required")).first().waitFor();
      expect(await old.getByLabel(quantity).inputValue()).toBe("1");
      // single-assignment-ignore: Playwright types in a form field.
      await name.fill("Samantha");
      await old.getByRole("button", save).click();
      await old
        .getByText(t("attendee_form.saved_updated", { value: "Samantha" }))
        .first()
        .waitFor();
      await old.goto(edit);
      expect(await name.inputValue()).toBe("Samantha");
      expect(await old.getByLabel(quantity).inputValue()).toBe("2");
    });
  });
});
