import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import { detectIframeMode } from "#shared/request-context.ts";
import { ticketPage } from "#templates/public/reservations/ticket-page.tsx";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import {
  registerPublicTemplateHooks,
  ticketListing,
} from "#test/ui/templates/helpers.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** A minimal public-nav prop set — the fixed root links only, no page tree. */
const navProps = (): PublicNavProps => ({
  groupLinks: [],
  groupMenuOpen: false,
  hasContact: false,
  hasNews: false,
  hasOrder: false,
  hasReviews: false,
  hasTerms: false,
  pages: {
    activeRootId: null,
    currentChildren: [],
    rootPageNodes: [],
    submenuLevels: [],
  },
});

describe("ticketPage (site menu)", () => {
  beforeAll(setupAdminPageTest);
  registerPublicTemplateHooks();

  test("shows the site menu above the form on a normal page", () => {
    const html = ticketPage({
      listings: [ticketListing({ name: "Listing" })],
      nav: navProps(),
      slugs: ["listing"],
    });
    expectIncludesAll(html, [
      '<div class="admin-nav-group">',
      'aria-label="Site menu"',
      '<a href="/listings">',
    ]);
  });

  test("drops the site menu in iframe mode even when one is supplied", async () => {
    await withRequestContext(() => {
      detectIframeMode(new URL("https://example.com/?iframe=true"));
      const html = ticketPage({
        listings: [ticketListing({ name: "Listing" })],
        nav: navProps(),
        slugs: ["listing"],
      });
      assertStringIncludes(
        html,
        '<body class="iframe" data-page-family="public">',
      );
      assert(!html.includes("admin-nav-group"));
      assert(!html.includes('aria-label="Site menu"'));
    });
  });
});
