/** The public reviews page and the admin review records. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addReview,
  deleteReview,
  fields,
  saveRedirect,
  withReviews,
} from "#test/blackbox/reviews/support.ts";
import { followed, loggedIn } from "#test/blackbox/settings.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  disablePublicSite,
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";

describeWithEnv("the reviews page", { db: true }, () => {
  it("starts with no reviews", () =>
    withReviews(async (app) => {
      const list = await app.get("/admin/site/reviews");
      expectIncludesAll(list.html, ["No reviews yet."]);
      expect((await app.get("/reviews")).status).toBe(404);
    }));

  it("saves the page intro and switch from the reviews page", async () => {
    await enablePublicSite();
    try {
      const app = await loggedIn();
      const home = await app.get("/admin/site");
      expect(home.html).not.toContain('action="/admin/site/reviews/toggle"');

      const off = await app.get("/admin/site/reviews");
      expect(off.status).toBe(200);
      expectIncludesAll(off.html, [
        "Show reviews",
        "Show the reviews page, review sections on item pages, and the Reviews admin page.",
        'action="/admin/site/reviews/toggle"',
        'name="reviewsIntroText"',
      ]);
      expect(inputNamed(off.html, "reviewsIntroText")).toContain("disabled");
      expect(off.html).not.toContain('action="/admin/site/reviews/intro"');
      expect((await app.get("/reviews")).status).toBe(404);

      const enabled = await followed(
        app,
        await saveRedirect(
          app,
          "/admin/site/reviews",
          { reviewsEnabled: "true" },
          "/admin/site/reviews/toggle",
        ),
      );
      expect(enabled.html).toContain("Reviews page enabled");

      const on = await app.get("/admin/site/reviews");
      expectIncludesAll(on.html, [
        "Reviews page",
        "Reviews page intro",
        'action="/admin/site/reviews/intro"',
      ]);
      expect(inputNamed(on.html, "reviewsIntroText")).not.toContain("disabled");

      const created = await addReview(
        app,
        "An intro reviewer",
        "https://example.com/reviews/intro",
      );
      expect(created.html).toContain("Review created");
      expect((await app.get("/reviews")).status).toBe(200);

      const savedIntro = await followed(
        app,
        await saveRedirect(
          app,
          "/admin/site/reviews",
          { reviewsIntroText: "Read **our reviews**." },
          "/admin/site/reviews/intro",
        ),
      );
      expect(savedIntro.html).toContain("Reviews page updated");
      expectIncludesAll((await app.get("/reviews")).html, [
        "Read <strong>our reviews</strong>.",
        "An intro reviewer",
      ]);

      const tooLongIntro = await followed(
        app,
        await saveRedirect(
          app,
          "/admin/site/reviews",
          { reviewsIntroText: "x".repeat(MAX_TEXTAREA_LENGTH + 1) },
          "/admin/site/reviews/intro",
        ),
      );
      expect(tooLongIntro.html).toContain(
        `Reviews intro must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      );
    } finally {
      await setReviewsPageEnabled(false);
      await disablePublicSite();
    }
  });

  it("shows a saved review on the public page", () =>
    withReviews(async (app) => {
      await addReview(
        app,
        "Sample customer",
        "https://example.com/reviews/sample",
      );
      const page = await createApp(inProcess).get("/reviews");

      expect(page.status).toBe(200);
      expectIncludesAll(page.html, [
        '<ul class="reviews-grid">',
        "Sample customer",
        "A new review.",
        "Rated 5 out of 5 stars",
        'href="/reviews"',
      ]);
    }));

  it("lets the owner add, edit, and delete a review", () =>
    withReviews(async (app) => {
      const list = await app.get("/admin/site/reviews");
      expect(list.status).toBe(200);
      expectIncludesAll(list.html, ["Add review"]);

      const created = await addReview(
        app,
        "A new reviewer",
        "https://example.com/reviews/new",
      );
      expect(created.html).toContain("Review created");
      const form = (await app.get("/admin/site/reviews/new")).html;
      expect(form).toContain("Review details");
      expect(form.match(/<fieldset/g)).toHaveLength(1);
      expect(form).toContain('name="url"');
      expect(form).not.toContain("Public link");
      const publicPage = await app.get("/reviews");
      expectIncludesAll(publicPage.html, ["A new reviewer", "A new review."]);

      const edited = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/1/edit",
          fields("An edited reviewer", "https://example.com/reviews/new"),
        ),
      );
      expect(edited.html).toContain("Review updated");
      expect((await app.get("/reviews")).html).toContain("An edited reviewer");
      expect((await app.get("/reviews")).html).not.toContain("A new reviewer");

      const removed = await deleteReview(app, "An edited reviewer");
      expect(removed.html).toContain("Review deleted");
      expect((await app.get("/reviews")).html).not.toContain(
        "An edited reviewer",
      );
    }));

  it("saves reviews with no rating and no URL", () =>
    withReviews(async (app) => {
      for (const name of ["First bare reviewer", "Second bare reviewer"]) {
        const saved = await followed(
          app,
          await app.submit(
            "/admin/site/reviews/new",
            { date: "2026-11-24", name, rating: "", text: "Short.", url: "" },
            "/admin/site/reviews",
          ),
        );
        expect(saved.html).toContain("Review created");
      }
      const page = (await app.get("/reviews")).html;
      expectIncludesAll(page, ["First bare reviewer", "Second bare reviewer"]);
      expect(page).not.toContain("review-link");
      expect(page).not.toContain('class="rating"');

      const edit = (await app.get("/admin/site/reviews/1/edit")).html;
      expect(edit).toContain('value="First bare reviewer"');
      expect(edit).toMatch(/<input[^>]*name="url"[^>]*>/);
      expect(edit).not.toMatch(/<input[^>]*name="url"[^>]*value=/);
      expect(edit).not.toMatch(/<input[^>]*name="rating"[^>]*value=/);
    }));

  it("refuses a review URL another review already has", () =>
    withReviews(async (app) => {
      await addReview(
        app,
        "First reviewer",
        "https://example.com/reviews/same",
      );
      const refused = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          fields("A second reviewer", "https://example.com/reviews/same"),
          "/admin/site/reviews",
        ),
      );
      expect(refused.html).toContain(
        "That review URL is already used by another review.",
      );
      expect((await app.get("/reviews")).html).not.toContain(
        "A second reviewer",
      );
    }));

  it("refuses a review URL that is not a web address", () =>
    withReviews(async (app) => {
      const refused = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          fields("A reviewer", "ftp://example.com/review"),
          "/admin/site/reviews",
        ),
      );
      expect(refused.html).toContain(
        "Enter a full review URL that starts with http:// or https://.",
      );
    }));

  it("saves a review text longer than a one-line box holds", () =>
    withReviews(async (app) => {
      const saved = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          fields("A long reviewer", "", "Good. ".repeat(60)),
          "/admin/site/reviews",
        ),
      );
      expect(saved.html).toContain("Review created");
    }));

  it("caps the review text at the textarea limit", () =>
    withReviews(async (app) => {
      const page = await app.get("/admin/site/reviews/new");
      const box = page.html.match(/<textarea[^>]*name="text"[^>]*>/)?.[0];
      const max = Number(box?.match(/maxlength="(\d+)"/)?.[1]);
      expect(max).toBeGreaterThan(250);

      const refused = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          fields("A long reviewer", "", "x".repeat(max + 1)),
          "/admin/site/reviews",
        ),
      );

      expect(refused.html).toContain(`${max} characters or fewer`);
    }));

  it("refuses an edit that takes another review's URL", () =>
    withReviews(async (app) => {
      await addReview(
        app,
        "First reviewer",
        "https://example.com/reviews/first",
      );
      await addReview(
        app,
        "Second reviewer",
        "https://example.com/reviews/second",
      );
      const refused = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/1/edit",
          fields("First reviewer", "https://example.com/reviews/second"),
        ),
      );
      expect(refused.html).toContain(
        "That review URL is already used by another review.",
      );
      expect((await app.get("/reviews")).html).toContain("First reviewer");
    }));

  it("shows no reviews page or link while reviews are off", async () => {
    await enablePublicSite();
    try {
      const page = await createApp(inProcess).get("/reviews");
      expect(page.status).toBe(404);
      expect((await createApp(inProcess).get("/")).html).not.toContain(
        'href="/reviews"',
      );
    } finally {
      await disablePublicSite();
    }
  });

  it("keeps the reviews editor while reviews are off", async () => {
    await enablePublicSite();
    try {
      const app = await loggedIn();
      const site = await app.get("/admin/site");
      expect(site.html).toContain('href="/admin/site/reviews"');
      const list = await app.get("/admin/site/reviews");
      expect(list.status).toBe(200);
      expect(list.html).toContain("Show reviews");
      expect((await app.get("/reviews")).status).toBe(404);
    } finally {
      await disablePublicSite();
    }
  });

  it("shows no reviews page or link when every review is deleted", () =>
    withReviews(async (app) => {
      await addReview(
        app,
        "The only reviewer",
        "https://example.com/reviews/only",
      );
      await deleteReview(app, "The only reviewer");
      expect((await app.get("/reviews")).status).toBe(404);
      expect((await app.get("/")).html).not.toContain('href="/reviews"');
    }));

  it("hides the review editor from a signed-out visitor", async () => {
    const page = await createApp(inProcess).get("/admin/site/reviews");

    expect(page.status).toBe(302);
    expect(page.location).toBe("/admin?return_url=%2Fadmin%2Fsite%2Freviews");
  });
});
