/**
 * What a create submission is allowed to say, and what it is told back.
 *
 * The one-off template promises a date, so a blank one is refused before
 * anything is written. An editor may create a listing but may not set the
 * webhook URL or the defaults flag, because both decide where attendee
 * details are posted.
 */

import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { buildCreateListingForm } from "#test-utils/db-helpers/listing-forms.ts";
import { testListingInput } from "#test-utils/factories.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockMultipartRequest } from "#test-utils/request.ts";
import {
  adminMultipartPost,
  createTestEditorSession,
  testCsrfToken,
} from "#test-utils/session.ts";
import {
  featureSetting,
  setupStripe,
  withSetting,
} from "#test-utils/settings.ts";

const DATE_REQUIRED = "A date is required for one-off listings";

const oneOffForm = (name: string, date: string) => ({
  ...buildCreateListingForm(
    testListingInput({ date, listingType: "standard", name }),
  ),
  templateId: "one-off-event",
});

const storedListing = async (name: string) =>
  (await getAllListings()).find((one) => one.name === name);

describeWithEnv("creating a one-off event", { db: true }, () => {
  it("refuses a blank date and says why", async () => {
    const { response } = await adminMultipartPost(
      "/admin/listing",
      oneOffForm("No Date", ""),
    );

    expect(response.status).toBe(400);
    assertStringIncludes(await response.text(), DATE_REQUIRED);
    expect((await getAllListings()).map((one) => one.name)).toEqual([]);
  });

  it("accepts the same form once a date is filled in", async () => {
    const { response } = await adminMultipartPost(
      "/admin/listing",
      oneOffForm("With Date", "2026-09-01T10:00"),
    );

    expectRedirect(response);
    expect((await storedListing("With Date"))?.listingType).toBe("standard");
  });

  it("saves an undated subscription from the one-off form", async () => {
    await setupStripe();
    await withSetting(featureSetting("subscriptions"), async () => {
      const { response } = await adminMultipartPost("/admin/listing", {
        ...oneOffForm("Monthly", ""),
        customise: "1",
        recurringInterval: "month",
        recurringPrice: "5.00",
        unitPrice: "10.00",
      });

      expectRedirect(response);
      expect(await storedListing("Monthly")).toMatchObject({
        date: "",
        recurringInterval: "month",
        recurringPrice: 500,
      });
    });
  });

  it("does not ask a daily listing for a date", async () => {
    // The date rule is the one-off template's alone, so a daily submission
    // carrying the same template id is judged on its own shape.
    const { response } = await adminMultipartPost("/admin/listing", {
      ...buildCreateListingForm(
        testListingInput({ listingType: "daily", name: "Every Week" }),
      ),
      templateId: "one-off-event",
    });

    expectRedirect(response);
    expect((await storedListing("Every Week"))?.listingType).toBe("daily");
  });
});

describeWithEnv("a rejected create", { db: true }, () => {
  it("comes back at 400 with the Customise box as it was left", async () => {
    const { response } = await adminMultipartPost("/admin/listing", {
      ...buildCreateListingForm(testListingInput({ name: "" })),
      customise: "1",
      templateId: "weekly-event",
    });

    expect(response.status).toBe(400);
    assertStringIncludes(
      await response.text(),
      '<input checked id="customise-listing" name="customise"',
    );
  });

  it("leaves the Customise box shut when it was not ticked", async () => {
    const { response } = await adminMultipartPost("/admin/listing", {
      ...buildCreateListingForm(testListingInput({ name: "" })),
      templateId: "weekly-event",
    });

    assertStringIncludes(
      await response.text(),
      '<input id="customise-listing" name="customise"',
    );
  });
});

describeWithEnv("what a create writes down", { db: true }, () => {
  it("records the new listing in the activity log", async () => {
    await adminMultipartPost(
      "/admin/listing",
      buildCreateListingForm(testListingInput({ name: "Logged Create" })),
    );

    assertArrayIncludes(await activityMessages(), [
      "Listing 'Logged Create' created",
    ]);
  });
});

describeWithEnv("an editor creating a listing", { db: true }, () => {
  /** Post a create as an editor, whatever they put in the form. */
  const editorCreate = async (
    cookie: string,
    values: TestFormValues,
  ): Promise<Response> => {
    const { handleRequest } = await import("#routes");
    return await handleRequest(
      mockMultipartRequest(
        "/admin/listing",
        { ...values, csrfToken: await testCsrfToken() },
        cookie,
      ),
    );
  };

  // A set default makes the defaults switch a real box on the owner's page.
  for (const [sends, name, boxes] of [
    [
      "sends the webhook URL that attendee details are posted to",
      "Editor Webhook",
      { webhookUrl: "https://attacker.example.com/steal" },
    ],
    [
      "switches the new listing on to the site defaults",
      "Editor Defaults",
      { useDefaults: "1" },
    ],
  ] as const) {
    it(`is refused when the form ${sends}`, async () => {
      await settings.update.listingDefaults({ hidden: true });
      const { cookie } = await createTestEditorSession();

      const response = await editorCreate(cookie, {
        ...buildCreateListingForm(testListingInput({ name }), "editor"),
        ...boxes,
      });

      expect([response.status, await storedListing(name)]).toEqual([
        400,
        undefined,
      ]);
    });
  }
});
