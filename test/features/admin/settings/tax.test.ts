import { assertFalse, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { attendeeTaxSavedMessage } from "#features/admin/attendee-tax.ts";
import { parseTaxSettings } from "#features/admin/settings/tax.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import { TaxSaveFields } from "#templates/admin/attendee-form/tax.tsx";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  extractInputValue,
  hasCheckedInput,
  inputTagWithValue,
} from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, getTestSession } from "#test-utils/session.ts";

type TaxValues = Parameters<typeof parseTaxSettings>[0];

/** The tax form values, expecting no stored tax and a blank rate. */
const settingsForm = (entries: Partial<TaxValues>): TaxValues => ({
  expectedTax: JSON.stringify({ mode: "none" }),
  taxMode: "none",
  taxRate: "",
  ...entries,
});

describe("parseTaxSettings", () => {
  it("accepts none with a blank rate", () => {
    const parsed = parseTaxSettings(
      settingsForm({ taxMode: "none", taxRate: "" }),
    );
    expect(parsed).toEqual({
      expected: { mode: "none" },
      ok: true,
      policy: { mode: "none" },
    });
  });

  it("accepts none with a rate typed in", () => {
    const parsed = parseTaxSettings(
      settingsForm({ taxMode: "none", taxRate: "20" }),
    );
    expect(parsed).toEqual({
      expected: { mode: "none" },
      ok: true,
      policy: { mode: "none" },
    });
  });

  it("parses a rate into basis points", () => {
    const parsed = parseTaxSettings(
      settingsForm({ taxMode: "add_to_total", taxRate: "20.5" }),
    );
    expect(parsed).toEqual({
      expected: { mode: "none" },
      ok: true,
      policy: { mode: "add_to_total", rateBasisPoints: 2050 },
    });
  });

  for (const taxRate of ["twenty", "20.555", "-1", "20%"]) {
    it(`refuses the rate ${taxRate}`, () => {
      const parsed = parseTaxSettings(
        settingsForm({ taxMode: "add_to_total", taxRate }),
      );
      expect(parsed).toEqual({
        error: "Enter a non-negative tax rate with at most two decimal places.",
        ok: false,
      });
    });
  }

  it("refuses an unreadable stored expected policy", () => {
    const parsed = parseTaxSettings(settingsForm({ expectedTax: "{" }));
    expect(parsed).toEqual({
      error: "Tax settings are invalid. Reload the page and try again.",
      ok: false,
    });
  });

  it("refuses a form without the policy it read", () => {
    const parsed = parseTaxSettings(settingsForm({ expectedTax: "" }));
    expect(parsed).toEqual({
      error: "Tax settings are invalid. Reload the page and try again.",
      ok: false,
    });
  });
});

describe("attendeeTaxSavedMessage", () => {
  it("reports the tax and balance change when the assessment changed", () => {
    const message = attendeeTaxSavedMessage("Dana", {
      afterBalance: 12000,
      afterTax: 2000,
      beforeBalance: 10000,
      beforeTax: 0,
      changed: true,
      token: "t",
    });
    expectIncludesAll(message, [
      "Saved Dana",
      "Tax changed from £0 to £20",
      "outstanding balance changed from £100 to £120",
    ]);
  });

  it("shows a zero before balance as plain zero, not negative zero", () => {
    const message = attendeeTaxSavedMessage("Dana", {
      afterBalance: 1200,
      afterTax: 1200,
      beforeBalance: -0,
      beforeTax: 0,
      changed: true,
      token: "t",
    });
    assertStringIncludes(message, "outstanding balance changed from £0 to £12");
    assertFalse(message.includes("-£0"));
  });

  it("reports the plain update when the assessment did not change", () => {
    const message = attendeeTaxSavedMessage("Dana", {
      afterBalance: 10000,
      afterTax: 0,
      beforeBalance: 10000,
      beforeTax: 0,
      changed: false,
      token: "t",
    });
    expect(message).toBe("Updated Dana");
  });
});

describe("TaxSaveFields", () => {
  it("explains the pending change and carries the preview token", () => {
    const html = String(
      TaxSaveFields({
        preview: {
          afterBalance: 12000,
          afterTax: 2000,
          beforeBalance: 10000,
          beforeTax: 0,
          changed: true,
          token: "tok-1",
        },
      }),
    );
    expectIncludesAll(html, [
      'name="taxPreview"',
      'value="tok-1"',
      "Your Tax settings changed. Save this customer to apply them",
      "Amount",
      "Saved now",
      "After you save",
      "£20",
      "£120",
    ]);
  });

  it("explains that the booking already uses the current settings", () => {
    const html = String(
      TaxSaveFields({
        preview: {
          afterBalance: 10000,
          afterTax: 0,
          beforeBalance: 10000,
          beforeTax: 0,
          changed: false,
          token: "tok-2",
        },
      }),
    );
    assertStringIncludes(
      html,
      "This order already uses your current Tax settings",
    );
  });
});

/** Stores the given policy, then posts the site's tax form, which asks for
 *  the given added rate while expecting the policy it read. The fixed
 *  expected policy is what makes the stale save refused. */
const postTaxForm = async (stored: TaxPolicy, rate: string) => {
  await settings.update.tax(stored);
  return adminFormPost("/admin/settings/tax", {
    expectedTax: JSON.stringify({ mode: "none" }),
    taxMode: "add_to_total",
    taxRate: rate,
  });
};

describeWithEnv("server (settings form) — tax save", { db: true }, () => {
  it("saves a tax choice through the settings form", async () => {
    const { response, cookie } = await postTaxForm({ mode: "none" }, "20");
    expect(response.status).toBe(302);
    expect(settings.tax).toEqual({
      mode: "add_to_total",
      rateBasisPoints: 2000,
    });
    const page = await awaitTestRequest("/admin/settings/payment", {
      cookie,
    });
    const html = await page.text();
    expect(hasCheckedInput(html, "taxMode", "add_to_total")).toBe(true);
    expect(inputTagWithValue(html, "20.00", "taxRate")).not.toBe("");
  });

  it("refuses a mode that the form does not offer", async () => {
    await settings.update.tax({ mode: "none" });
    const { response } = await adminFormPost("/admin/settings/tax", {
      expectedTax: JSON.stringify({ mode: "none" }),
      taxMode: "wat",
      taxRate: "20",
    });
    expectFlash(
      response,
      "Tax settings are invalid. Reload the page and try again.",
      false,
    );
    expect(settings.tax).toEqual({ mode: "none" });
  });

  it("treats a missing rate box as blank", async () => {
    await settings.update.tax({ mode: "none" });
    const { response } = await adminFormPost("/admin/settings/tax", {
      expectedTax: JSON.stringify({ mode: "none" }),
      taxMode: "none",
    });
    expectFlash(response, "Tax settings saved");
    expect(settings.tax).toEqual({ mode: "none" });
  });

  it("refuses a rate the site cannot store", async () => {
    const { response } = await postTaxForm(
      { mode: "none" },
      "99999999999999999999",
    );
    expect(response.status).toBe(302);
    expect(settings.tax).toEqual({ mode: "none" });
  });

  it("refuses a save whose stored setting has moved", async () => {
    const { response } = await postTaxForm(
      { mode: "add_to_total", rateBasisPoints: 2000 },
      "20",
    );
    expect(response.status).toBe(302);
    expect(settings.tax).toEqual({
      mode: "add_to_total",
      rateBasisPoints: 2000,
    });
  });

  it("shows an empty rate box when the site collects no tax", async () => {
    await settings.update.tax({ mode: "none" });
    const { cookie } = await getTestSession();
    const page = await awaitTestRequest("/admin/settings/payment", {
      cookie,
    });
    const html = await page.text();
    expect(hasCheckedInput(html, "taxMode", "none")).toBe(true);
    expect(html).toContain('name="taxRate"');
    expect(extractInputValue(html, "taxRate")).toBeNull();
  });
});
