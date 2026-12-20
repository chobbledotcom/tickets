import { assertFalse, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { attendeeTaxSavedMessage } from "#routes/admin/attendee-tax.ts";
import { parseTaxSettings } from "#routes/admin/settings/tax.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import { TaxSaveFields } from "#templates/admin/attendee-form/tax.tsx";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  extractInputValue,
  hasCheckedInput,
  inputTagWithValue,
} from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost, getTestSession } from "#test-utils/session.ts";
import { settingsFormDraft } from "#test-utils/settings.ts";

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

  it("refuses a rate that is not a number", () => {
    const parsed = parseTaxSettings(
      settingsForm({ taxMode: "add_to_total", taxRate: "twenty" }),
    );
    expect(parsed).toEqual({
      error: "Enter a non-negative tax rate with at most two decimal places.",
      ok: false,
    });
  });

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
    expect(response.status).toBe(303);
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
    await expectFormError(response, "Enter a non-negative tax rate");
    expect(settings.tax).toEqual({ mode: "none" });
  });

  it("refuses a stale policy even when both tabs chose the same rate", async () => {
    const stored = { mode: "add_to_total", rateBasisPoints: 2000 } as const;
    const { response } = await postTaxForm(stored, "20");
    await expectFormError(response, "Tax settings changed", 409);
    expect(settings.tax).toEqual(stored);
  });

  it("keeps the original tax and revision after an invalid edit in a stale tab", async () => {
    const path = "/admin/settings/tax";
    const page = "/admin/settings/payment";
    await settings.update.tax({ mode: "none" });
    await settings.loadKeys([]);
    const settingsVersion = String(settings.version);
    const first = await adminFormPost(path, {
      ...settingsForm({ taxMode: "add_to_total", taxRate: "20" }),
      settingsVersion,
    });
    expect(first.response.status).toBe(303);
    const draft = {
      ...settingsForm({ taxMode: "calculate_from_total", taxRate: "bad" }),
      settingsVersion,
    };
    const invalid = await adminFormPost(path, draft);
    const html = await expectFormError(
      invalid.response,
      "Enter a non-negative tax rate",
    );
    const original = settingsFormDraft(html, path);
    expect(original).toMatchObject(draft);
    const corrected = { ...original, taxRate: "12.5" };
    const stale = await adminFormPost(path, corrected);
    const refused = await expectFormError(
      stale.response,
      "Tax settings changed",
      409,
    );
    expect(settingsFormDraft(refused, path, page)).toMatchObject({
      ...draft,
      taxRate: "12.5",
    });
    expect(settings.tax).toEqual({
      mode: "add_to_total",
      rateBasisPoints: 2000,
    });
  });

  it("does not give an incomplete tax draft the latest policy", async () => {
    const path = "/admin/settings/tax";
    const { response } = await adminFormPost(path, {
      taxMode: "add_to_total",
      taxRate: "15",
    });
    const html = await expectFormError(response, "Tax settings are invalid");
    expect(settingsFormDraft(html, path).expectedTax).toBe("");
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
