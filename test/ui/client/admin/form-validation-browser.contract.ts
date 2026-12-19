import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithBrowser("admin form controls", { db: true }, (contract) => {
  it("updates the copy preview for literal spaces and paired dates", async () => {
    const group = await createTestGroup({ name: "Fairs" });
    await createTestListing({
      date: "2026-03-02T18:00",
      groupId: group.id,
      name: "Summer - Fair",
    });
    await contract.withPage(async (page) => {
      await page.goto(`/admin/groups/${group.id}/duplicate`);
      const field = (name: string) => page.locator(`input[name="${name}"]`);
      const date = page.locator("[data-preview-new-date]");
      // single-assignment-ignore: Playwright fills the browser controls.
      await field("nameFind").fill(" - ");
      // single-assignment-ignore: Playwright fills the browser controls.
      await field("nameReplace").fill(": ");
      expect(await page.locator("[data-preview-new-name]").innerText()).toBe(
        "Summer: Fair",
      );
      // single-assignment-ignore: Playwright fills the browser controls.
      await field("dateFind").fill("2026-03-02");
      expect(await date.innerText()).toBe("2026-03-02 18:00");
      // single-assignment-ignore: Playwright fills the browser controls.
      await field("dateReplace").fill("2026-03-09");
      expect(await date.innerText()).toBe("2026-03-09 18:00");
    });
  });

  it("keeps the recipient and limits the message on the SMS form", async () => {
    await adminFormPost("/admin/settings/sms-gateway", {
      smsGatewayPassphrase: "gateway-passphrase",
      smsGatewayPassword: "password",
      smsGatewayUsername: "host",
    });
    const listing = await createTestListing({ name: "Evening" });
    const { attendee } = await createTestAttendeeDirect(
      listing.id,
      "Visitor",
      "visitor@example.com",
      1,
      "+447700900123",
    );
    await contract.withPage(async (page) => {
      await page.goto(
        `/admin/sms?listing=${listing.id}&attendee=${attendee.id}`,
      );
      const form = page.locator('form[action="/admin/sms"]');
      const message = form.getByRole("textbox");
      expect(await message.isVisible()).toBe(true);
      // single-assignment-ignore: Playwright fills the browser controls.
      await message.fill("a".repeat(1001));
      expect(await message.inputValue()).toBe("a".repeat(1000));
      for (const [name, id] of [
        ["attendee", attendee.id],
        ["listing", listing.id],
      ] as const) {
        expect(await form.locator(`input[name="${name}"]`).inputValue()).toBe(
          String(id),
        );
      }
    });
  });
});
