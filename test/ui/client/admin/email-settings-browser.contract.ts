import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithBrowser("email settings", { db: true }, (contract) => {
  it("refuses an invalid sender on save but lets the owner disconnect", async () => {
    await adminFormPost("/admin/settings/email", {
      emailApiKey: "re_test_key",
      emailFromAddress: "tickets@example.com",
      emailProvider: "resend",
    });
    await contract.withPage(async (page) => {
      await page.goto("/admin/settings/emails");
      const form = page.locator('form[action="/admin/settings/email"]');
      const provider = form.getByRole("combobox");
      const sender = form.getByLabel(t("settings.advanced.from_address"));
      const key = form.getByLabel(t("settings.advanced.api_key"));
      const save = form.getByRole("button", {
        name: t("settings.advanced.save_email_settings"),
      });
      expect(await provider.inputValue()).toBe("resend");
      expect(await key.inputValue()).toBe(MASK_SENTINEL);
      expect(await sender.inputValue()).toBe("tickets@example.com");

      // single-assignment-ignore: Playwright types in a form field.
      await sender.fill("not-an-email");
      await provider.selectOption("");
      await save.click();
      await page
        .getByText(t("success.email_provider_disabled"))
        .first()
        .waitFor();
      expect(await provider.inputValue()).toBe("");
      expect(await key.inputValue()).toBe("");
      expect(await sender.inputValue()).toBe("");
      const testForm = page.locator(
        'form[action="/admin/settings/email/test"]',
      );
      expect(await testForm.count()).toBe(0);

      // single-assignment-ignore: Playwright types in a form field.
      await sender.fill("sender@localhost");
      await provider.selectOption("resend");
      // single-assignment-ignore: Playwright types in a form field.
      await key.fill("re_draft");
      await save.click();
      expect(
        await form.locator('input[name="emailFromAddress"]:invalid').count(),
      ).toBe(1);
      expect(await key.inputValue()).toBe("re_draft");
      // single-assignment-ignore: Playwright types in a form field.
      await sender.fill("new@example.com");
      await save.click();
      await page
        .getByText(t("success.email_settings_updated"))
        .first()
        .waitFor();
      expect(await key.inputValue()).toBe(MASK_SENTINEL);
      expect(await sender.inputValue()).toBe("new@example.com");
    });
  });
});
