import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { runReviewImport } from "#scripts/importers/reviews/import.ts";
import {
  author,
  date,
  deps,
  externalLink,
  facebookCollection,
  facebookRow,
  googleCollection,
  googlePermalink,
  googleRow,
  importGoogle,
  options,
  reviewBase,
  scrape,
  site,
  source,
  sourceBase,
  stored,
  targetLinks,
  token,
} from "#test/scripts/importers/reviews/support.ts";
import {
  assertActorInput,
  callBody,
  callPaths,
} from "#test/scripts/importers/transport-support.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";

const postReview = (body: unknown) => ({
  review: { ...stored(20), ...(body as object) },
});

describe("review imports", () => {
  test("plans a bounded Google scrape without any Tickets writes", async () => {
    const api = site([], []);
    using requests = scrape(
      [
        {
          reviews: [
            googleRow("one", { stars: 1 }),
            googleRow("stars-only", { text: " " }),
            googleRow("", { stars: 2 }),
            googleRow("bad-date", { publishedAtDate: "2025-02-31T00:00:00Z" }),
          ],
        },
        {
          authorName: author,
          publishedAtDate: date,
          rating: 2,
          reviewId: "flat",
          reviewText: "Written",
        },
        googleRow("capped"),
      ],
      "RUNNING",
    );
    const report = await runReviewImport(
      options("google", { maxReviews: 5, plan: true }),
      deps(api.transport),
    );
    expect(report.source).toEqual({
      id: null,
      name: "Google reviews",
      status: "would-create",
    });
    expect(
      report.rows.map(({ externalId, status }) => [externalId, status]),
    ).toEqual([
      ["one", "would-create"],
      ["stars-only", "skipped"],
      [null, "skipped"],
      ["bad-date", "skipped"],
      ["flat", "would-create"],
    ]);
    expect(report.summary).toMatchObject({
      scraped: 5,
      skipped: 3,
      wouldCreate: 2,
    });
    expect(callPaths(api.calls)).toEqual([
      `GET ${sourceBase}`,
      `GET ${reviewBase}`,
    ]);
    expect(requestLines(requests)).toEqual([
      "POST https://api.apify.com/v2/acts/nwua9Gu5YrADL7ZDj/runs?maxTotalChargeUsd=5&timeout=900",
      "GET https://api.apify.com/v2/actor-runs/run",
      "GET https://api.apify.com/v2/actor-runs/run",
      "GET https://api.apify.com/v2/actor-runs/run/dataset",
      "GET https://api.apify.com/v2/datasets/dataset/items?clean=true&limit=5",
    ]);
    assertActorInput(requests.calls[0]?.args[1], token, {
      language: "en",
      maxReviews: 5,
      reviewsSort: "newest",
      scrapeReviewsPersonalData: true,
      startUrls: [{ url: googleCollection }],
    });
  });

  test("identifies Facebook posts, leaves recommendations unrated, and keeps provider copies separate", async () => {
    const api = site(
      [source(3, "google")],
      [stored(11, "Review words", googlePermalink)],
      {
        [`POST ${sourceBase}`]: () => ({ source: source(4, "facebook") }),
        [`POST ${reviewBase}`]: postReview,
      },
    );
    using requests = scrape([
      facebookRow({
        url: "https://m.facebook.com/person/posts/pfbidABC?tracking=no",
      }),
      facebookRow({
        rating: 2,
        recommendationId: 1234,
        url: "https://www.facebook.com/test",
      }),
      facebookRow({ url: "https://www.facebook.com/test" }),
      facebookRow({
        url: "https://www.facebook.com/permalink.php?id=52&story_fbid=pfbidOther&ref=no",
      }),
    ]);
    const report = await runReviewImport(
      options("facebook"),
      deps(api.transport),
    );
    expect(report.source).toEqual({
      id: 4,
      name: "Facebook reviews",
      status: "created",
    });
    expect(callBody(api.calls, `POST ${sourceBase}`)).toEqual({
      name: "Facebook reviews",
      url_pattern: facebookCollection,
    });
    expect(
      api.calls
        .filter(({ path, method }) => path === reviewBase && method === "POST")
        .map(({ body }) => body),
    ).toEqual([
      {
        date,
        external_id: "pfbidABC",
        external_source_id: 4,
        name: author,
        rating: null,
        text: "Review words",
        url: "https://www.facebook.com/person/posts/pfbidABC",
      },
      {
        date,
        external_id: "1234",
        external_source_id: 4,
        name: author,
        rating: 2,
        text: "Review words",
        url: null,
      },
      {
        date,
        external_id: "pfbidOther",
        external_source_id: 4,
        name: author,
        rating: null,
        text: "Review words",
        url: "https://www.facebook.com/permalink.php?story_fbid=pfbidOther&id=52",
      },
    ]);
    expect(report.rows[2]).toMatchObject({
      externalId: null,
      note: "No reliable review ID.",
      status: "skipped",
    });
    expect(report.summary).toMatchObject({ created: 3, errors: 0, skipped: 1 });
    expect(requestLines(requests)[0]).toBe(
      "POST https://api.apify.com/v2/acts/dX3d80hsNMilEwjXG/runs?maxTotalChargeUsd=5&timeout=900",
    );
    expect(JSON.parse(String(requests.calls[0]?.args[1]?.body))).toEqual({
      maxReviews: 10,
      startUrls: [{ url: facebookCollection }],
    });
  });

  test("updates a scoped review by ID, leaving item links and unreturned reviews unchanged", async () => {
    const first = externalLink("changed", 12);
    const second = externalLink("same", 13);
    const third = externalLink("not-scraped", 14);
    const sameUrl = "https://www.google.com/maps/reviews/data=!1sR2";
    const api = site(
      [source(3, "google")],
      [
        stored(12, "Previous words", googlePermalink),
        stored(13, "Review words", sameUrl),
        stored(14),
      ],
      {
        [`GET ${sourceBase}/3/links`]: () => ({
          links: [first, second, third],
        }),
        [`GET ${targetLinks}`]: () => ({ links: [first] }),
        [`PUT ${reviewBase}/12`]: (body) => ({
          review: { ...stored(12), ...(body as object) },
        }),
      },
    );
    const changed = googleRow("changed", {
      reviewUrl: "https://www.google.com/maps/contrib/123",
      stars: 1,
    });
    using _requests = scrape([
      changed,
      changed,
      googleRow("same", { reviewUrl: sameUrl }),
    ]);
    const report = await importGoogle(api.transport);
    expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([
      {
        body: { rating: 1, text: "Review words" },
        method: "PUT",
        path: `${reviewBase}/12`,
      },
    ]);
    expect(
      api.calls.find(({ path }) => path.startsWith(targetLinks))?.path,
    ).toBe(`${targetLinks}?link_id=12&link_type=review`);
    expect(report.rows).toEqual([
      { externalId: "changed", reviewId: 12, row: 1, status: "updated" },
      {
        externalId: "changed",
        note: "This review ID is repeated in the dataset.",
        row: 2,
        status: "skipped",
      },
      { externalId: "same", reviewId: 13, row: 3, status: "unchanged" },
    ]);
  });

  test("plans changes but refuses to overwrite a review that has links to both providers", async () => {
    const shared = externalLink("shared", 12);
    const single = externalLink("single", 13);
    const api = site(
      [source(3, "google"), source(4, "facebook")],
      [stored(12), stored(13)],
      {
        [`GET ${sourceBase}/3/links`]: () => ({ links: [shared, single] }),
      },
    );
    const transport: typeof api.transport = (request) => {
      const id = new URL(request.path, "https://example.com").searchParams.get(
        "link_id",
      );
      if (id === "12") {
        return Promise.resolve({
          data: { links: [shared, externalLink("other", 12, 4)] },
        });
      }
      if (id === "13") return Promise.resolve({ data: { links: [single] } });
      return api.transport(request);
    };
    using _requests = scrape([googleRow("shared"), googleRow("single")]);
    const report = await runReviewImport(
      options("google", { plan: true }),
      deps(transport),
    );
    expect(report.rows.map(({ status }) => status)).toEqual([
      "skipped",
      "would-update",
    ]);
    expect(report.rows[0]?.note).toBe(
      "This review has more than one external link.",
    );
    expect(api.calls.every(({ method }) => method === "GET")).toBe(true);
  });

  test("keeps manual reviews and does not claim URLs shared by two distinct rows", async () => {
    const sharedUrl = "https://www.google.com/maps/reviews/data=!1sR2";
    const api = site(
      [source(3, "google")],
      [stored(11, "Manual review", googlePermalink)],
      {
        [`GET ${sourceBase}/3/links`]: () => ({ links: [] }),
        [`POST ${reviewBase}`]: postReview,
      },
    );
    using _requests = scrape([
      googleRow("manual-link", { reviewUrl: googlePermalink }),
      googleRow("first", { reviewUrl: sharedUrl }),
      googleRow("second", { reviewUrl: sharedUrl }),
      googleRow("unique", {
        reviewUrl: "https://www.google.com/local/reviews?reviewid=unique",
      }),
    ]);
    const report = await importGoogle(api.transport);
    const writes = api.calls.filter(({ method }) => method !== "GET");
    expect(writes.every(({ method }) => method === "POST")).toBe(true);
    expect(
      writes.map(({ body }) =>
        typeof body === "object" && body !== null && "url" in body
          ? body.url
          : undefined,
      ),
    ).toEqual([
      null,
      null,
      "https://www.google.com/local/reviews?reviewid=unique",
    ]);
    expect(report.rows.map(({ note }) => note)).toEqual([
      "A Tickets review already uses the URL.",
      "More than one scraped review uses the URL.",
      "More than one scraped review uses the URL.",
      undefined,
    ]);
    expect(report.rows[0]?.status).toBe("skipped");
  });

  test("does not create a source for an already backfilled permalink", async () => {
    const api = site([], [stored(11, "Backfilled review", googlePermalink)]);
    using _requests = scrape([
      googleRow("provider-id", { reviewUrl: googlePermalink }),
    ]);
    const { rows, source: provision } = await importGoogle(api.transport);
    expect(rows[0]?.status).toBe("skipped");
    expect(rows[0]?.note).toBe("A Tickets review already uses the URL.");
    expect(provision).toMatchObject({ id: null, status: "not-needed" });
    expect(callPaths(api.calls)).toEqual([
      `GET ${sourceBase}`,
      `GET ${reviewBase}`,
    ]);
  });

  test("updates an already-linked review without taking another review's URL", async () => {
    const linked = externalLink("linked", 12);
    const api = site(
      [source(3, "google")],
      [
        stored(11, "Manual review", googlePermalink),
        stored(12, "Old words", "https://www.google.com/maps/reviews/other"),
      ],
      {
        [`GET ${sourceBase}/3/links`]: () => ({ links: [linked] }),
        [`GET ${targetLinks}`]: () => ({ links: [linked] }),
        [`PUT ${reviewBase}/12`]: () => ({
          review: stored(12, "Review words"),
        }),
      },
    );
    using _requests = scrape([
      googleRow("linked", { reviewUrl: googlePermalink }),
    ]);
    const report = await importGoogle(api.transport);
    expect(report.rows).toEqual([
      {
        externalId: "linked",
        note: "Another Tickets review already uses the URL.",
        reviewId: 12,
        row: 1,
        status: "updated",
      },
    ]);
    expect(callBody(api.calls, `PUT ${reviewBase}/12`)).toEqual({
      text: "Review words",
    });
  });

  test("refuses a dangling claim or a link changed since loading the source", async () => {
    const missing = externalLink("missing", 12);
    const changed = externalLink("changed", 13);
    const api = site([source(3, "google")], [stored(13)], {
      [`GET ${sourceBase}/3/links`]: () => ({ links: [missing, changed] }),
      [`GET ${targetLinks}`]: () => ({ links: [] }),
    });
    using _requests = scrape([googleRow("missing"), googleRow("changed")]);
    const report = await importGoogle(api.transport);
    expect(report.rows).toEqual([
      {
        externalId: "missing",
        note: "The external link names a missing review.",
        reviewId: 12,
        row: 1,
        status: "error",
      },
      {
        externalId: "changed",
        note: "The review's external link changed during the import.",
        reviewId: 13,
        row: 2,
        status: "error",
      },
    ]);
    expect(api.calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${sourceBase}`,
      `GET ${reviewBase}`,
      `GET ${sourceBase}/3/links`,
      `GET ${targetLinks}?link_id=13&link_type=review`,
    ]);
  });

  test("reports conflicts and failed writes without stopping the remaining rows", async () => {
    const api = site([source(3, "google")], [], {
      [`GET ${sourceBase}/3/links`]: () => ({
        links: [{ ...externalLink("listing", 11), link_type: "listing" }],
      }),
      [`POST ${reviewBase}`]: (body) =>
        typeof body === "object" &&
        body !== null &&
        "external_id" in body &&
        body.external_id === "race"
          ? {
              data: { error: "This external ID is not available" },
              status: 409,
            }
          : postReview(body),
    });
    using _requests = scrape([
      googleRow("conflict"),
      googleRow("conflict", { text: "Different words" }),
      googleRow("listing"),
      googleRow("race"),
      googleRow("new"),
    ]);
    const report = await importGoogle(api.transport);
    const statuses = ["error", "error", "error", "error", "created"];
    expect(report.rows.map(({ status }) => status)).toEqual(statuses);
    expect(report.rows[3]?.note).toBe(
      "This external ID is not available (status 409)",
    );
    expect(api.calls.filter(({ method }) => method === "POST")).toHaveLength(2);
  });

  test("does not start a scrape when the site cannot import these reviews", async () => {
    const wrongUrl = googleCollection.replace("ChIJ_test", "other");
    const mismatchedSource = { ...source(3, "google"), url_pattern: wrongUrl };
    const cases = [
      [
        site([], [], { [`GET ${reviewBase}`]: () => ({ reviews: [] }) }),
        "This Tickets site cannot add reviews with external IDs.",
      ],
      [
        site([], [], {
          [`GET ${reviewBase}`]: () => ({
            data: { error: "Not found" },
            status: 404,
          }),
        }),
        "Not found (status 404)",
      ],
      [
        site([source(3, "google"), source(5, "google")], []),
        "The site has more than one source named Google reviews.",
      ],
      [
        site([mismatchedSource], []),
        "The Google reviews source points to a different collection.",
      ],
    ] as const;
    using requests = stubFetch(new Error("Unexpected Apify request"));
    for (const [api, message] of cases) {
      await expect(importGoogle(api.transport)).rejects.toThrow(message);
    }
    expect(requestLines(requests)).toEqual([]);
  });

  test("reports actor failures without creating a source or any reviews", async () => {
    const api = site([], []);
    using _requests = scrape([{ error: "This page could not be opened" }]);
    await expect(
      runReviewImport(options("facebook"), deps(api.transport)),
    ).rejects.toThrow(
      "The review actor reported: This page could not be opened",
    );
    expect(api.calls.every(({ method }) => method === "GET")).toBe(true);
  });
});
