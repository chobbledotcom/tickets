import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { boxText, loggedIn, refusedPage } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const EMAIL = "/admin/settings/email";
const EMAILS = "/admin/settings/emails";

describeWithEnv("Two open settings forms", { db: true }, () => {
  it("does not replace a newer business address from an old tab", async () => {
    const owner = await loggedIn();
    const action = "/admin/settings/business-email";
    const form = await owner.get(EMAILS);
    const first = { businessEmail: "owner@example.com" };
    expect((await owner.submitPage(form, action, first)).status).toBe(303);
    const stale = await owner.submitPage(form, action, {
      businessEmail: "stale@example.com",
    });
    expect(boxText(refusedPage(stale, 409).html, "businessEmail")).toBe(
      "stale@example.com",
    );
    expect(boxText((await owner.get(EMAILS)).html, "businessEmail")).toBe(
      first.businessEmail,
    );
  });

  it("accepts an unrelated edit but refuses a second save of the same connection", async () => {
    const owner = await loggedIn();
    const initial = await owner.get(EMAILS);
    const privacy = await owner.submit(
      "/admin/privacy",
      { action: "save", retention: "1825" },
      "/admin/privacy/orphans",
    );
    expect(privacy.status).toBe(303);
    const first = {
      emailApiKey: "first-private-key",
      emailFromAddress: "first@example.com",
      emailProvider: "resend",
    };
    expect((await owner.submitPage(initial, EMAIL, first)).status).toBe(303);
    const second = {
      emailApiKey: "second-private-key",
      emailFromAddress: "second@example.com",
      emailProvider: "postmark",
    };
    const conflict = refusedPage(
      await owner.submitPage(initial, EMAIL, second),
      409,
    );
    expect(boxText(conflict.html, "emailFromAddress")).toBe(
      second.emailFromAddress,
    );
    expect(conflict.html).not.toContain("private-key");
    expect(conflict.html).toContain("Open the latest version");
    expect((await owner.submitPage(conflict, EMAIL, second)).status).toBe(409);
    const fresh = await owner.get(EMAILS);
    expect(boxText(fresh.html, "emailFromAddress")).toBe(
      first.emailFromAddress,
    );
    expect(fresh.html).not.toContain("private-key");
  });
});
