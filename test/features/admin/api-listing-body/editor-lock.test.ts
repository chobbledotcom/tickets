/** The closed fields of the JSON listing body: a writer who cannot set a field
 *  is refused when the body names it, whatever the value. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { setDemoModeForTest } from "#shared/demo/mode.ts";
import {
  editorSession,
  putJson,
  requestAs,
} from "#test-utils/api/admin-json.ts";
import { assertJson, expectApiError } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("Admin API listing body closed fields", { db: true }, () => {
  it("an owner session sets the listing state through the body", async () => {
    const listing = await createTestListing({ active: true, name: "Hall" });
    await assertJson<{ listing: { active: boolean } }>(
      putJson(`/api/admin/listings/${listing.id}`, {
        active: false,
        max_attendees: 10,
        name: "Hall",
      }),
      200,
      ({ listing: updated }) => {
        expect(updated.active).toBe(false);
      },
    );
  });

  it("an editor update omits locked fields cleanly and refuses them even at their stored values", async () => {
    const listing = await createTestListing({
      active: true,
      name: "Editor Lock HTTP",
      useDefaults: false,
      webhookUrl: "",
    });
    const path = `/api/admin/listings/${listing.id}`;
    const session = await editorSession();

    const response = await requestAs(session, path, {
      body: { description: "Open to all", name: "Edited" },
      method: "PUT",
    });
    expect(response.status).toBe(200);

    for (const [field, value] of [
      ["active", true],
      ["use_defaults", false],
      ["webhook_url", ""],
    ] as const) {
      await expectApiError(
        requestAs(session, path, {
          body: { [field]: value, name: "Edited" },
          method: "PUT",
        }),
        400,
        `editors cannot set ${field}`,
      );
    }
  });

  it("the demo refuses a webhook address", async () => {
    const listing = await createTestListing({ name: "Demo Hook" });
    setDemoModeForTest(true);
    try {
      await expectApiError(
        putJson(`/api/admin/listings/${listing.id}`, {
          webhook_url: "https://example.com/hook",
        }),
        400,
        "webhook_url cannot be set in the demo",
      );
    } finally {
      setDemoModeForTest(false);
    }
  });

  it("a site building field is refused while site building is off, and read while it is on", async () => {
    const listing = await createTestListing({ name: "Builder Gate" });
    const path = `/api/admin/listings/${listing.id}`;
    await expectApiError(
      putJson(path, { assign_built_site: false }),
      400,
      "assign_built_site needs site building turned on",
    );
    using _env = withEnv({ CAN_BUILD_SITES: "true" });
    const response = await putJson(path, { assign_built_site: false });
    expect(response.status).toBe(200);
  });
});
