import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, it } from "@std/testing/bdd";
import { hostEmail } from "#shared/email.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { validEmail } from "#test-utils/email.ts";
import { adminGet, createTestManagerSession } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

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

  it("serves the Tax and External sources sections", async () => {
    expectIncludesAll(await guideHtml(), [
      '<h3 id="tax">Tax</h3>',
      '<a href="/admin/settings/payment#settings-tax">Settings &rarr; Payment</a> and find <strong>Tax</strong>',
      '<h3 id="external-sources">External sources</h3>',
      "External sources — View a private list",
      "<code>https://diary.example/events/{external_id}</code>",
      "<code>POST /api/admin/attendees</code> returns the original customer with status 200.",
      "<code>POST /api/admin/reviews</code> returns status 400. It does not create another review.",
      '<h3 id="admin-api">Admin API</h3>',
    ]);
  });

  it("keeps the instructions without links to unavailable tools", async () => {
    const html = await guideHtml();
    expectIncludesAll(html, [
      "API documentation page",
      "You cannot invite a new delivery agent",
      "Existing delivery agents can still sign in",
      "Site &rarr; Reviews",
    ]);
    for (const path of [
      "api-keys",
      "api-keys/docs",
      "external-sources",
      "ledger",
      "logistics",
      "logistics/run-sheet",
      "site/reviews",
    ]) {
      expect(html).not.toContain(`href="/admin/${path}"`);
    }
  });

  it("links to enabled tools only for roles that can open them", async () => {
    await enableFeature("apiKeys");
    await enableFeature("externalSources");
    expectIncludesAll(await guideHtml(), [
      '<a href="/admin/api-keys">API Keys</a>',
      '<a href="/admin/api-keys/docs">API documentation page</a>',
      '<a href="/admin/external-sources">External sources</a>',
    ]);

    const cookie = await createTestManagerSession();
    const response = await awaitTestRequest("/admin/guide", { cookie });
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, ["API documentation page", "External sources"]);
    expect(html).not.toContain('href="/admin/api-keys');
    expect(html).not.toContain('href="/admin/external-sources"');
    expect(html).not.toContain('href="/admin/settings/payment');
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
    const response = await awaitTestRequest("/admin/guide");
    expect(response.status).toBe(302);
  });
});
