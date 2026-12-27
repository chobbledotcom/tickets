import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createListingChoicePost } from "#features/admin/listing-choice-post.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";

/** Build the handler under test with a spy standing in for the id writer. */
const makeHandler = (selectIds?: (ids: number[]) => Promise<number[]>) => {
  const saved: { listingId: number; ids: number[] }[] = [];
  const handler = createListingChoicePost({
    feature: "questions",
    fieldName: "choice_ids",
    label: "Widgets",
    noun: "widget",
    pattern: "/admin/listing/:id/questions",
    ...(selectIds ? { selectIds: (_tx, ids) => selectIds(ids) } : {}),
    saveIds: (_tx, listingId, ids) => {
      saved.push({ ids, listingId });
      return Promise.resolve();
    },
    tab: "widgets",
  });
  return { handler, saved };
};

const postChoices = async (
  handler: ReturnType<typeof makeHandler>["handler"],
  id: number,
  data: Record<string, string | string[]>,
): Promise<Response> =>
  handler(
    mockFormRequest(
      `/admin/listing/${id}/widgets`,
      { csrfToken: await testCsrfToken(), ...data },
      await testCookie(),
    ),
    { id },
  );

describeWithEnv("admin listing choice post", { db: true }, () => {
  it("saves the posted ids, logs the plural count, and redirects", async () => {
    await enableFeature("questions");
    const listing = await createTestListing({ name: "Fair" });
    const { handler, saved } = makeHandler();

    const response = await postChoices(handler, listing.id, {
      choice_ids: ["4", "7"],
    });

    expect(saved).toEqual([{ ids: [4, 7], listingId: listing.id }]);
    expectRedirect(response, `/admin/listing/${listing.id}/widgets`);
    expectFlash(response, "Widgets updated");
    assertArrayIncludes(await activityMessages(), [
      "Widgets updated for 'Fair' (2 widgets)",
    ]);
  });

  it("saves only allowed choices and logs the singular count", async () => {
    await enableFeature("questions");
    const listing = await createTestListing({ name: "Custom" });
    const { handler, saved } = makeHandler((ids) =>
      Promise.resolve(ids.filter((id) => id > 3)),
    );

    const response = await postChoices(handler, listing.id, {
      choice_ids: ["3", "7"],
    });

    response.body?.cancel();
    expect(saved).toEqual([{ ids: [7], listingId: listing.id }]);
    assertArrayIncludes(await activityMessages(), [
      "Widgets updated for 'Custom' (1 widget)",
    ]);
  });

  it("is not found while the feature is off", async () => {
    const listing = await createTestListing({ name: "Gated" });
    const { handler, saved } = makeHandler();

    const response = await postChoices(handler, listing.id, {
      choice_ids: "1",
    });

    expect(response.status).toBe(404);
    expect(saved).toEqual([]);
  });
});
