/** The staff bulk form on the check-in page a staff login reads: one hidden
 * field whose name and value are what the POST route reads, flipping between
 * admit and checkout as the rows come in. The door-only view's forms live in
 * scanner-rendering.test.ts; this renders the staff page's own template. */

import { assert } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { pairKey } from "#shared/keys.ts";
import { checkinAdminPage } from "#templates/checkin.tsx";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withCsrfRequest } from "#test-utils/csrf-request.ts";
import { testTokenEntry } from "#test-utils/factories.ts";

/** The staff view of GET /checkin/:tokens: check-in allowed, staff (not
 * door-only) affordances, links to the admin pages. */
const STAFF_PAGE_OPTIONS = {
  canCheckIn: true,
  doorOnly: false,
  linkAdminPages: true,
  surface: surfaceCtx("owner", false, "servicing"),
} as const;

describe("the staff bulk form on the check-in admin page", () => {
  it("admits with the true spelling while a row still waits", () =>
    withCsrfRequest(() => {
      const html = checkinAdminPage(
        [testTokenEntry()],
        new Map([[pairKey(1, 1), { checked_in: 0, quantity: 1 }]]),
        "/checkin/test-token-1",
        "",
        "example.com",
        undefined,
        STAFF_PAGE_OPTIONS,
      );

      // The hidden field's name and value are exactly what the POST reads
      // (form.get("check_in") === "true"): admit means the true spelling.
      expectIncludesAll(html, [
        'class="bulk-checkin"',
        'name="checkIn" type="hidden" value="true"',
      ]);
      assert(!html.includes("bulk-checkout"));
    }));

  it("offers checkout with the false spelling once every row is in", () =>
    withCsrfRequest(() => {
      const html = checkinAdminPage(
        [testTokenEntry({ attendee: { checked_in: 1, quantity: 1 } })],
        new Map([[pairKey(1, 1), { checked_in: 1, quantity: 1 }]]),
        "/checkin/test-token-1",
        "",
        "example.com",
        undefined,
        STAFF_PAGE_OPTIONS,
      );

      // The flipped action submits the false spelling — any other value would
      // read as another admit and re-check the rows instead of undoing them.
      expectIncludesAll(html, [
        'class="bulk-checkout"',
        'name="checkIn" type="hidden" value="false"',
      ]);
      assert(!html.includes('value="true"'));
    }));
});
