import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { hostEmail } from "#shared/email/index.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { validEmail } from "#test-utils/email.ts";
import { availableSettingsHtml } from "#test-utils/guide.ts";
import { adminGet } from "#test-utils/session.ts";
import { featureSetting, withSetting } from "#test-utils/settings.ts";

/** The guide page as the owner sees it. */
const guideHtml = async (path = "/admin/guide"): Promise<string> => {
  const response = await adminGet(path);
  expect(response.status).toBe(200);
  return response.text();
};

describeWithEnv("admin guide routes", { db: true }, () => {
  afterEach(() => {
    hostEmail.resetOverride();
  });

  it("serves the staff guide", async () => {
    assertStringIncludes(await guideHtml(), "Guide");
  });

  it("serves the formatting help on its own route", async () => {
    assertStringIncludes(
      await guideHtml("/admin/formatting"),
      "Text formatting",
    );
  });

  it("links a settings page only when its feature is on", async () => {
    const html = availableSettingsHtml(
      await withSetting(featureSetting("attributes"), guideHtml),
    );
    expectIncludesAll(html, [
      '<a href="/admin/attributes">Attributes</a>',
      "<li>Questions — Ask customers extra questions when they place an order (when Questions is on)</li>",
    ]);
    assert(!html.includes('href="/admin/questions"'));
  });

  it("serves the Tax and External sources sections", async () => {
    expectIncludesAll(await guideHtml(), [
      '<h3 id="tax">Tax</h3>',
      '<a href="/admin/settings/payment#settings-tax">Settings &rarr; Payment</a> and find <strong>Tax</strong>',
      '<h3 id="external-sources">External sources</h3>',
      '<a href="/admin/external-sources">External sources</a>',
      "<code>https://diary.example/events/{external_id}</code>",
      '<h3 id="admin-api">Admin API</h3>',
    ]);
  });

  it("shows nothing about host email when the host has none", async () => {
    hostEmail.setOverride(null);
    assert(!(await guideHtml()).includes("host@example.com"));
  });

  it("names the host's from-address and provider when it has them", async () => {
    hostEmail.setOverride({
      apiKey: "key",
      fromAddress: validEmail("host@example.com"),
      provider: "resend",
    });
    const html = await guideHtml();
    expectIncludesAll(html, ["host@example.com", "Resend"]);
  });

  it("turns an unauthenticated visitor away", async () => {
    const { awaitTestRequest } = await import("#test-utils/app-request.ts");
    const response = await awaitTestRequest("/admin/guide");
    expect(response.status).toBe(302);
  });
});
