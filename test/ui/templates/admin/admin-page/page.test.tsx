/**
 * The link to a listing's admin page.
 */

import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminListingLink } from "#templates/admin/admin-page.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";

describe("the link to a listing's admin page", () => {
  beforeAll(setupAdminPageTest);

  it("names the listing and points at its own page", () => {
    const html = String(adminListingLink({ id: 12, name: "Gala Night" }));

    expect(html).toBe('<a href="/admin/listing/12">Gala Night</a>');
  });
});
