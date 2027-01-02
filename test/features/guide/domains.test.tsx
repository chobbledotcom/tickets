import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { renderGuideSections } from "#features/guide/components.tsx";
import { domainsSections } from "#features/guide/domains.tsx";
import { withAdminSurface } from "#shared/admin-surface/context.ts";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_IMAGE_SIZE } from "#shared/limits.ts";
import { testAdminSurface } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { availableSettingsHtml } from "#test-utils/guide.ts";

describe("guide domains sections", () => {
  it("pins every section, its title key, and its entries in order", () => {
    const described = withAdminSurface(
      testAdminSurface("owner", { builder: true }),
      domainsSections,
    ).map(({ entries, id, titleKey }) => ({
      entries: entries.map((entry) =>
        typeof entry === "string"
          ? entry
          : "id" in entry
            ? entry.id
            : entry.custom,
      ),
      id,
      titleKey,
    }));

    expect(described).toEqual([
      {
        entries: [
          "what_is_host_subdomain",
          "how_do_i_register_a_subdomain",
          "can_i_use_both_a_subdomain_and",
        ],
        id: "host-subdomain",
        titleKey: "host_subdomain",
      },
      {
        entries: [
          "what_is_a_domain_name",
          "where_do_i_buy_a_domain_name",
          "setup_custom_domain",
          "what_does_validation_do",
          "what_if_validation_fails",
          "which_domain_is_used_for_ticket_links",
        ],
        id: "custom-domain",
        titleKey: "custom_domain",
      },
      {
        entries: [
          "available_settings",
          "promote_chobble_tickets",
          "how_does_the_header_image_work",
          "advanced_settings",
          "turn_reviews_on",
          "what_are_redirects",
          "what_is_debug_page",
          "what_is_the_debug_footer",
        ],
        id: "settings",
        titleKey: "settings_overview",
      },
      {
        entries: [
          "what_are_built_sites",
          "how_do_i_create_a_new_tickets",
          "what_do_i_need_before_building_a",
          "can_i_add_a_site_record_without",
          "what_happens_when_a_site_plan",
        ],
        id: "built-sites",
        titleKey: "built_sites",
      },
    ]);
  });

  it("drops the built-sites section when the builder is off", () => {
    const ids = withAdminSurface(
      testAdminSurface("owner", { builder: false }),
      domainsSections,
    ).map(({ id }) => id);
    expect(ids).toEqual(["host-subdomain", "custom-domain", "settings"]);
  });

  it("links allowed settings pages and names disabled ones as plain text", () => {
    const owner = testAdminSurface("owner", { enabled: ["warehouse"] });
    const html = availableSettingsHtml(
      withAdminSurface(owner, () =>
        String(renderGuideSections(domainsSections())),
      ),
    );
    expectIncludesAll(html, [
      '<a href="/admin/settings/account">Account</a>',
      '<a href="/admin/settings/warehouse">Warehouse</a>',
      "<li>Attributes — Create reusable details to attach to listings (when Attributes is on)</li>",
      "<li>Domains — Register a free host subdomain or connect your own domain name (when offered by your host)</li>",
    ]);
    assert(!html.includes('href="/admin/attributes"'));
    assert(!html.includes('href="/admin/settings/domains"'));
  });

  it("keeps owner-only settings pages as plain text for managers", () => {
    const manager = testAdminSurface("manager", { enabled: ["warehouse"] });
    const html = availableSettingsHtml(
      withAdminSurface(manager, () =>
        String(renderGuideSections(domainsSections())),
      ),
    );
    expectIncludesAll(html, [
      "The Settings page (owners only) lists each settings page",
      "Links to Debug and the System map sit at the bottom of the main Settings page.",
      "<li>Warehouse — Choose how warehouse kit readiness treats reserved accessories (when Warehouse is on)</li>",
    ]);
    assert(!html.includes('href="/admin/settings"'));
    assert(!html.includes('href="/admin/debug"'));
    assert(!html.includes('href="/admin/settings/warehouse"'));
  });
});

it("the sections keep the anchors the settings page links to", () => {
  const html = String(renderGuideSections(domainsSections()));
  // The advanced-settings intro deep-links these two anchors.
  expectIncludesAll(html, [
    '<h3 id="host-subdomain">',
    '<h3 id="custom-domain">',
    // The settings-overview section carries its own anchor too.
    '<h3 id="settings">',
  ]);
});

it("states the header image size limit the site actually uses", () => {
  const html = String(renderGuideSections(domainsSections()));
  assertStringIncludes(html, `up to ${formatBytes(MAX_IMAGE_SIZE)} in size`);
});

it("the host subdomain answer does not promise the ending", () => {
  const html = String(renderGuideSections(domainsSections()));
  // The host sets the DNS zone, so only the check can name the full address.
  expectIncludesAll(html, [
    "You pick the first part of the name",
    "sets the ending",
    "only when your host offers subdomains",
  ]);
  assert(!html.includes("site answers at"));
});

it("the custom-domain answer notes when its section is absent", () => {
  const html = String(renderGuideSections(domainsSections()));
  assertStringIncludes(
    html,
    "ask the company that runs this site for you to turn it on",
  );
});

it("the out-of-stock answer gates its promises on an email provider", () => {
  const html = withAdminSurface(
    testAdminSurface("owner", { builder: true }),
    () => String(renderGuideSections(domainsSections())),
  );
  assertStringIncludes(html, "When email is set up");
  // The Built Sites page is owner-only, so the answer must not link it.
  assert(!html.includes('href="/admin/built-sites"'));
  assertStringIncludes(html, "Built Sites");
});

it("the answers name the request-hostname fallback", () => {
  const html = String(renderGuideSections(domainsSections()));
  // The system keeps the raw request hostname — a bunny.run request keeps
  // bunny.run links — so the copy must not claim a fixed b-cdn.net address.
  expectIncludesAll(html, [
    "the address the visitor used to open the site",
    "b-cdn.net</code> or <code>bunny.run</code>",
  ]);
});
