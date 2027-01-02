import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ReviewListSchema,
  ReviewRowSchema,
} from "#features/reviews/api-schema.ts";
import { ItemLinksAnswerSchema } from "#shared/admin-api/item-links.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectRefusedApiWrites } from "#test/blackbox/record-pages.ts";
import {
  addListing,
  createdId,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withExternalLinkWriteFault } from "#test-utils/db-fault.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import {
  createTestEditorSession,
  requestAsSession,
  testCsrfToken,
} from "#test-utils/session.ts";

const reviewBody = (listingId: number) => ({
  date: "2026-11-01",
  items: [{ item_id: listingId, item_type: "listing" }],
  name: "Ada",
  rating: 5,
  text: "Lovely winter box.",
  url: "https://example.com/reviews/ada",
});

const apiFor = async () => {
  const app = createApp(inProcess);
  await app.logIn();
  return openApi(app);
};

const setupListing = async (name: string) => ({
  api: await apiFor(),
  listing: await createTestListing({ name }),
});

const reviewFrom = (body: unknown) =>
  v.parse(v.object({ review: ReviewRowSchema }), body).review;

const REVIEWS = "/api/admin/reviews";
const SOURCES = "/api/admin/external-sources";

const addSource = (api: Api, name: string) =>
  createdId(api, SOURCES, "source", {
    name,
    url_pattern: "https://example.com/reviews",
  });

const importedReview = {
  date: "2026-11-02",
  external_id: "provider-review-1",
  name: "Grace",
  text: "Lovely service.",
};

const listedReviews = async (api: Api) =>
  expectJson(await api.get(REVIEWS), 200, ReviewListSchema).reviews;

describeWithEnv("review admin API", { db: true }, () => {
  it("lists no reviews on a site with none", async () => {
    const api = await apiFor();
    expect(expectJson(await api.get(REVIEWS), 200, ReviewListSchema)).toEqual({
      reviews: [],
    });
  });

  it("refuses a review body that the rule rejects", async () => {
    const api = await apiFor();
    const refused = await api.post(REVIEWS, {
      date: "2026-11-01",
      name: "Ada",
      text: "Lovely",
      url: "not a web address",
    });
    expect(refused.status).toBe(400);
    expect(await listedReviews(api)).toEqual([]);
  });

  it("refuses invalid dates without adding or changing a review", async () => {
    const api = await apiFor();
    const body = { name: "Ada", text: "Great" };
    const invalid = "date has an invalid value";
    await expectRefusedApiWrites(
      api,
      "POST",
      REVIEWS,
      [
        [{ ...body, date: "2026-02-30" }, invalid],
        [{ ...body, date: "  " }, "date is required"],
      ],
      REVIEWS,
    );

    const created = await api.post(REVIEWS, { ...body, date: " 2028-02-29 " });
    expect(created.status).toBe(201);
    const review = reviewFrom(created.body);
    expect(review.date).toBe("2028-02-29");
    const path = `${REVIEWS}/${review.id}`;
    await expectRefusedApiWrites(
      api,
      "PUT",
      path,
      [
        [{ date: "bad" }, invalid],
        [{ date: "  " }, invalid],
      ],
      path,
    );
  });

  it("creates a review with item links and lists it", async () => {
    const { api, listing } = await setupListing("Winter box");

    const created = await api.post(
      "/api/admin/reviews",
      reviewBody(listing.id),
    );
    expect(created.status).toBe(201);
    const review = reviewFrom(created.body);
    expect("url_index" in review).toBe(false);
    expect(review).toMatchObject({
      date: "2026-11-01",
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Ada",
      rating: 5,
      text: "Lovely winter box.",
      url: "https://example.com/reviews/ada",
    });

    const duplicateUrl = await api.post(REVIEWS, reviewBody(listing.id));
    expect(duplicateUrl.status).toBe(400);

    const listed = await api.get("/api/admin/reviews");
    expect(listed.status).toBe(200);
    expect(
      v.parse(v.object({ reviews: v.array(ReviewRowSchema) }), listed.body)
        .reviews,
    ).toEqual([review]);

    const reviewPath = `/api/admin/reviews/${review.id}`;
    const updated = await api.put(reviewPath, {
      name: "Ada B",
    });
    expect(updated.status).toBe(200);
    expect(reviewFrom(updated.body)).toMatchObject({
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Ada B",
      text: "Lovely winter box.",
    });

    const refused = await api.put(reviewPath, {
      items: [{ item_id: listing.id + 1, item_type: "listing" }],
      name: "Must not be saved",
    });
    expect(refused.status).toBe(400);

    const kept = await api.get(reviewPath);
    expect(kept.status).toBe(200);
    expect(reviewFrom(kept.body)).toMatchObject({
      items: review.items,
      name: "Ada B",
    });

    const cleared = await api.put(reviewPath, {
      items: [],
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
    expect(cleared.status).toBe(200);
    expect(reviewFrom(cleared.body)).toMatchObject({
      items: [],
      name: "Ada B",
      rating: 4,
      url: "https://example.com/reviews/ada-b",
    });
    const persisted = await api.get(reviewPath);
    expect(persisted.status).toBe(200);
    expect(reviewFrom(persisted.body).items).toEqual([]);
  });

  it("accepts omitted optional review fields", async () => {
    const api = await apiFor();

    const created = await api.post("/api/admin/reviews", {
      date: "2026-11-02",
      name: "Grace",
      text: "No rating, URL, or links.",
    });
    expect(created.status).toBe(201);
    expect(reviewFrom(created.body)).toMatchObject({
      items: [],
      name: "Grace",
      rating: null,
      url: null,
    });
  });

  it("claims one external id per source and releases it on delete", async () => {
    const api = await openApi(await loggedInWithFeatures());
    expect(expectJson(await api.get(REVIEWS), 200, ReviewListSchema)).toEqual({
      external_ids_enabled: true,
      reviews: [],
    });
    const google = await addSource(api, "Google reviews");
    const facebook = await addSource(api, "Facebook reviews");
    const body = { ...importedReview, external_source_id: google };
    const created = await api.post(REVIEWS, body);
    expect(created.status).toBe(201);
    const { id } = reviewFrom(created.body);
    const links = `${SOURCES}/${google}/links`;
    expect((await api.get(links)).body).toMatchObject({
      links: [
        {
          external_id: body.external_id,
          link_id: id,
          link_type: "review",
        },
      ],
    });

    const duplicate = await api.post(REVIEWS, { ...body, name: "Duplicate" });
    expect(duplicate.status).toBe(200);
    expect(reviewFrom(duplicate.body)).toEqual(reviewFrom(created.body));

    const badDuplicate = await api.post(REVIEWS, {
      ...body,
      date: "2026-02-30",
    });
    expect(badDuplicate.status).toBe(400);

    const otherSource = await api.post(REVIEWS, {
      ...body,
      external_source_id: facebook,
      name: "Other source",
    });
    expect(otherSource.status).toBe(201);
    expect((await listedReviews(api)).map(({ name }) => name)).toEqual([
      "Other source",
      "Grace",
    ]);

    const removed = await api.del(`${REVIEWS}/${id}`, {
      confirm_identifier: body.name,
    });
    expect(removed.status).toBe(200);
    expect((await api.get(links)).body).toEqual({ links: [] });
    const recreated = await api.post(REVIEWS, body);
    expect(recreated.status).toBe(201);
    expect(reviewFrom(recreated.body).name).toBe(body.name);
  });

  it("recovers from concurrent duplicate external review creates and answers 409 when another record holds the id", async () => {
    const api = await openApi(await loggedInWithFeatures());
    const google = await addSource(api, "Google reviews");
    const links = `${SOURCES}/${google}/links`;
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Held Listing",
    });
    const raceBody = {
      ...importedReview,
      external_id: "rev-race",
      external_source_id: google,
      items: [{ item_id: listing.id, item_type: "listing" }],
      name: "Racer",
      url: "https://example.com/reviews/racer",
    };
    using _lag = laggingReplica();
    const [raceA, raceB] = await Promise.all([
      api.post(REVIEWS, raceBody),
      api.post(REVIEWS, raceBody),
    ]);
    expect([raceA.status, raceB.status].toSorted()).toEqual([200, 201]);
    const winner = reviewFrom(raceA.body);
    expect(winner).toEqual(reviewFrom(raceB.body));
    expect(winner.items).toEqual([
      { item_id: listing.id, item_type: "listing" },
    ]);

    const replay = await api.post(REVIEWS, raceBody);
    expect(replay.status).toBe(200);
    expect(reviewFrom(replay.body)).toEqual(winner);

    const linkListing = await api.post(links, {
      external_id: "held-by-listing",
      link_id: listing.id,
      link_type: "listing",
    });
    expect(linkListing.status).toBe(201);
    const conflict = await api.post(REVIEWS, {
      ...importedReview,
      external_id: "held-by-listing",
      external_source_id: google,
      name: "Conflict",
    });
    expect(conflict.status).toBe(409);
    expect((conflict.body as { error: string }).error).toContain("listing");
    expect((await listedReviews(api)).map(({ name }) => name)).toEqual([
      "Racer",
    ]);
  });

  it("rolls the review back when the external link write fails", async () => {
    const api = await openApi(await loggedInWithFeatures());
    const source = await addSource(api, "Google reviews");
    const body = { ...importedReview, external_source_id: source };
    await expect(
      withExternalLinkWriteFault(() => api.post(REVIEWS, body)),
    ).rejects.toThrow("external link write refused");
    expect(await listedReviews(api)).toEqual([]);
    const retry = await api.post(REVIEWS, body);
    expect(retry.status).toBe(201);
    expect((await api.get(`${SOURCES}/${source}/links`)).body).toMatchObject({
      links: [{ link_id: reviewFrom(retry.body).id }],
    });
  });

  it("refuses an incomplete or unknown external identity without saving a review", async () => {
    const api = await openApi(await loggedInWithFeatures());
    expect((await api.post(REVIEWS, importedReview)).status).toBe(400);
    expect(
      (await api.post(REVIEWS, { ...importedReview, external_source_id: 999 }))
        .status,
    ).toBe(400);
    expect(await listedReviews(api)).toEqual([]);
  });

  it("cannot add an external review with External sources off", async () => {
    const api = await apiFor();
    const refused = await api.post(REVIEWS, {
      ...importedReview,
      external_source_id: 1,
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      error: expect.stringContaining("external sources feature is disabled"),
    });
    expect(await listedReviews(api)).toEqual([]);
  });

  it("allows an editor to add a review but not to claim an external id", async () => {
    const api = await openApi(await loggedInWithFeatures());
    const source = await addSource(api, "Google reviews");
    const { cookie } = await createTestEditorSession();
    const csrfToken = await testCsrfToken();
    const listAsEditor = await inProcess(
      requestAsSession(REVIEWS, { cookie, csrfToken }),
    );
    expect(listAsEditor.status).toBe(200);
    expect(v.parse(ReviewListSchema, await listAsEditor.json())).toEqual({
      reviews: [],
    });

    const postAsEditor = (body: object) =>
      inProcess(
        requestAsSession(
          REVIEWS,
          { cookie, csrfToken },
          {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
            method: "POST",
          },
        ),
      );
    const refused = await postAsEditor({
      ...importedReview,
      external_source_id: source,
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: "Only the owner can link a review to an external source.",
    });
    const created = await postAsEditor({
      date: importedReview.date,
      name: importedReview.name,
      text: importedReview.text,
    });
    expect(created.status).toBe(201);
    expect((await listedReviews(api)).map(({ name }) => name)).toEqual([
      "Grace",
    ]);
  });

  it("offers the linked records as choices", async () => {
    const { api, listing } = await setupListing("Linked listing");

    const answer = await api.get("/api/admin/item-links");
    expect(answer.status).toBe(200);
    expect(
      v.parse(ItemLinksAnswerSchema, answer.body)["item-links"],
    ).toContainEqual({
      active: true,
      id: listing.id,
      label: "Linked listing",
      type: "listing",
    });
  });
});
