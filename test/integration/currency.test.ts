import { assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminGet } from "#test-utils/session.ts";
import { seedCountry } from "#test-utils/settings.ts";

describeWithEnv("integration: currency from country", { db: true }, () => {
  it("default country GB uses GBP (pound symbol)", async () => {
    const response = await adminGet("/admin/guide");
    const html = await response.text();
    // The guide page renders formatCurrency(1000) which is £10.00 for GBP
    assertStringIncludes(html, "£10");
  });

  it("country US derives USD (dollar symbol)", async () => {
    await seedCountry("US");

    const response = await adminGet("/admin/guide");
    const html = await response.text();
    assertStringIncludes(html, "$10");
  });

  it("country JP derives JPY (yen symbol, no decimals)", async () => {
    await seedCountry("JP");

    const response = await adminGet("/admin/guide");
    const html = await response.text();
    assertStringIncludes(html, "¥");
  });

  it("country DE derives EUR (euro symbol)", async () => {
    await seedCountry("DE");

    const response = await adminGet("/admin/guide");
    const html = await response.text();
    assertStringIncludes(html, "€");
  });

  it("currency is reflected on admin dashboard", async () => {
    await seedCountry("US");
    await createTestListing({ unitPrice: 1000 });

    const response = await adminGet("/admin");
    const html = await response.text();
    // Dashboard shows income with formatCurrency, should use $ for USD
    assertStringIncludes(html, "$");
  });
});
