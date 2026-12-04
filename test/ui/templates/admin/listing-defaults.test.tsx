import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import type { ListingDefaults } from "#shared/listing-defaults.ts";
import { adminListingDefaultsPage } from "#templates/admin/listing-defaults.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const render = (
  defaults: ListingDefaults = {},
  hasLogistics = true,
  bookNowText = "",
): string =>
  adminListingDefaultsPage(OWNER_SESSION, defaults, hasLogistics, bookNowText);

describe("adminListingDefaultsPage", () => {
  beforeAll(setupAdminPageTest);

  test("posts back to its own path", () => {
    assertStringIncludes(render(), 'action="/admin/listing-defaults"');
  });

  test("shows the site button text with its saved value", () => {
    const html = render({}, true, "Get tickets");
    expectIncludesAll(html, [
      'name="bookNowText"',
      'value="Get tickets"',
      'maxlength="250"',
    ]);
  });

  test("offers the logistics default when the feature is on", () => {
    assertStringIncludes(render({}, true), 'name="defaultUsesLogistics"');
  });

  test("leaves the logistics default out when the feature is off", () => {
    assert(!render({}, false).includes('name="defaultUsesLogistics"'));
  });

  test("draws a number control for a number default", () => {
    const html = render({ minimumDaysBefore: 3 });
    expectIncludesAll(html, ['name="defaultMinimumDaysBefore"', 'value="3"']);
  });

  test("draws a url control for a url default", () => {
    const html = render({ webhookUrl: "https://example.com/hook" });
    expectIncludesAll(html, [
      'name="defaultWebhookUrl"',
      "https://example.com/hook",
    ]);
  });

  test("draws the day checkboxes, ticked for the chosen days", () => {
    const html = render({ bookableDays: ["Monday"] });
    expectIncludesAll(html, ['name="defaultBookableDaysEnabled"', "Monday"]);
  });

  test("offers no default, yes and no for a true/false default", () => {
    const html = render({}, true);
    expectIncludesAll(html, ["No default", 'value="1"', 'value="0"']);
  });

  test("shows an error above the form when one is given", () => {
    const html = adminListingDefaultsPage(OWNER_SESSION, {}, true, "", "Nope");
    assertStringIncludes(html, "Nope");
  });

  test("shows a success message when one is given", () => {
    const html = adminListingDefaultsPage(
      OWNER_SESSION,
      {},
      true,
      "",
      undefined,
      "Saved",
    );
    assertStringIncludes(html, "Saved");
  });
});
