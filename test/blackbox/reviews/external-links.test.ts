import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addReview, withReviews } from "#test/blackbox/reviews/support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createLink, createSource } from "#test-utils/external-sources.ts";
import { disablePublicSite, useFeatures } from "#test-utils/settings.ts";

describeWithEnv("external review links", { db: true }, () => {
  useFeatures("externalSources");

  it("opens the linked review's edit page", () =>
    withReviews(async (app) => {
      await addReview(app, "Linked reviewer", "https://example.com/reviews/1");
      const { source } = await createSource({
        name: "Review site",
        url_pattern: "https://example.com/reviews/{external_id}",
      });
      await createLink(Number(source.id), {
        external_id: "1",
        link_id: 1,
        link_type: "review",
      });

      const directory = await app.get("/admin/external-sources");
      expect(directory.status).toBe(200);
      const reviewEdit = "/admin/site/reviews/1/edit";
      expect(directory.html).toContain(`<a href="${reviewEdit}">Review 1</a>`);
      const edit = await app.get(reviewEdit);
      expect(edit.status).toBe(200);
      expect(edit.html).toContain("Linked reviewer");

      await disablePublicSite();
      const hidden = await app.get("/admin/external-sources");
      expect(hidden.html).toContain("Review 1");
      expect(hidden.html).not.toContain(`href="${reviewEdit}"`);
      expect(hidden.html).toContain('href="https://example.com/reviews/1"');
    }));
});
