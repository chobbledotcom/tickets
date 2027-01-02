import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminApiDocsPage,
  adminApiKeyDeletePage,
  adminApiKeysPage,
  apiKeySummaryRows,
} from "#features/api-keys/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import {
  expectIncludesAll,
  tableRowContaining,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { enableFeature } from "#test-utils/settings.ts";

const API_KEY = {
  created: "2026-07-11T10:00:00.000Z",
  id: 7,
  lastUsed: "",
  name: "Deploy key",
};

const ENDPOINT = {
  description: "Collect every listing the site offers.",
  method: "GET",
  path: "/api/listings",
  request: '{ "slug": "summer" }',
  response: '{ "listings": [] }',
};

describeWithEnv("adminApiKeyDeletePage", { db: true }, () => {
  beforeAll(setupAdminPageTest);

  it("renders the warning, confirm prompt, and dangerous submit", async () => {
    await enableFeature("apiKeys");
    const html = withOwnerRole(() => adminApiKeyDeletePage(API_KEY));

    expectIncludesAll(html, [
      'action="/admin/api-keys/7/delete"',
      "<p>Warning: This will permanently delete this API key. Any integrations using it will stop working immediately.</p>",
      "<p>To delete this API key, type its name &quot;Deploy key&quot; into the box below:</p>",
      'name="confirmIdentifier" placeholder="Deploy key" required',
      '<button class="danger" type="submit">',
      "/icons.svg#trash-2",
      "Delete API Key",
      "<title>Delete: Deploy key",
      // The delete page sits in the same Users section as the list.
      '<a class="active" href="/admin/users">Users</a>',
    ]);
  });

  it("renders a rejected-submit error", () => {
    const html = withOwnerRole(() =>
      adminApiKeyDeletePage(API_KEY, "API key name does not match."),
    );

    assertStringIncludes(html, "API key name does not match.");
  });

  it("the manage page's summary rows name their label keys", () => {
    expect(apiKeySummaryRows(API_KEY)).toEqual([
      { labelKey: "common.created", value: "Saturday 11 July 2026" },
      { labelKey: "api_keys.col.last_used", value: "Never" },
    ]);
  });
});

describeWithEnv("API key pages in read-only mode", { db: true }, () => {
  beforeAll(setupAdminPageTest);

  it("hides the create form from the key list", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = withOwnerRole(() => adminApiKeysPage([API_KEY]));
    assertStringIncludes(html, "Deploy key");
    assert(!html.includes('action="/admin/api-keys"'));
  });

  it("formats created and last-used dates consistently", () => {
    const html = withOwnerRole(() =>
      adminApiKeysPage([{ ...API_KEY, lastUsed: "2026-07-12T11:00:00.000Z" }]),
    );

    assertStringIncludes(
      tableRowContaining(html, "Deploy key"),
      "<td>Saturday 11 July 2026</td><td>Sunday 12 July 2026</td>",
    );
  });

  it("the key table names its created and last-used columns and links each key", async () => {
    await enableFeature("apiKeys");
    const html = withOwnerRole(() => adminApiKeysPage([API_KEY]));
    expectIncludesAll(html, [
      "<th>Name</th>",
      "<th>Created</th>",
      "<th>Last used</th>",
      '<a href="/admin/api-keys/7">Deploy key</a>',
      // With the feature on, the nav marks the page's Users section active.
      '<a class="active" href="/admin/users">Users</a>',
    ]);
  });

  it("a fresh key carries its copy notice and bearer example", () => {
    const html = withOwnerRole(() =>
      adminApiKeysPage([API_KEY], "tik_live_secret"),
    );
    expectIncludesAll(html, [
      '<div class="warning">',
      "Copy your API key now",
      "<pre><code>tik_live_secret</code></pre>",
      "<p>Use it with: <code>Authorization: Bearer YOUR_KEY</code></p>",
    ]);
  });

  it("the list links its docs page and its guide", () => {
    const html = withOwnerRole(() => adminApiKeysPage([API_KEY]));
    expectIncludesAll(html, [
      '<a href="/admin/api-keys/docs">',
      'href="/admin/guide#api"',
      'action="/admin/api-keys"',
    ]);
  });
});

describe("adminApiDocsPage", () => {
  beforeAll(setupAdminPageTest);

  it("labels and code-fences each endpoint's request and response", () => {
    const html = withOwnerRole(() => adminApiDocsPage([ENDPOINT], []));
    // The entry's summary line: method, path, dash, description.
    expectIncludesAll(html, [
      "<code>GET /api/listings</code> — Collect every listing",
      "<strong>Request:</strong>",
      "<pre><code>{ &quot;slug&quot;: &quot;summer&quot; }</code></pre>",
      "<strong>Response:</strong>",
      "<pre><code>{ &quot;listings&quot;: [] }</code></pre>",
    ]);
  });

  it("an endpoint without a request body shows only its response", () => {
    const html = withOwnerRole(() =>
      adminApiDocsPage([{ ...ENDPOINT, request: "" }], []),
    );
    assert(!html.includes("Request:"));
  });

  it("the three doc sections keep their headings and intros", () => {
    const html = withOwnerRole(() => adminApiDocsPage([ENDPOINT], [ENDPOINT]));
    // Every docs section is a prose block, so its copy sits in .prose.
    expectIncludesAll(html, [
      '<div class="prose"><h3>Authentication</h3>',
      "Admin API endpoints require authentication via API key or session cookie:",
      "<h3>Public API</h3>",
      "<h3>Admin API</h3>",
      "Requires <code>Authorization: Bearer YOUR_API_KEY</code> header. Each endpoint allows the same roles",
      // The whole page keeps the shell's active tab and title.
      "<title>API Documentation",
    ]);
  });

  it("the authentication section code-fences its bearer header", () => {
    const html = withOwnerRole(() => adminApiDocsPage([ENDPOINT], []));
    expectIncludesAll(html, [
      "<pre><code>Authorization: Bearer YOUR_API_KEY</code></pre>",
      "Public API endpoints require no authentication.",
    ]);
  });
});

describeWithEnv("adminApiDocsPage with API keys on", { db: true }, () => {
  beforeAll(setupAdminPageTest);

  it("the docs page sits in the Users section, beside the key list", async () => {
    await enableFeature("apiKeys");
    const html = withOwnerRole(() => adminApiDocsPage([ENDPOINT], []));

    expectIncludesAll(html, [
      '<a class="active" href="/admin/users">Users</a>',
    ]);
  });
});
