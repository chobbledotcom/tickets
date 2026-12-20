import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hasNewsPosts } from "#db/news-posts.ts";
import { sitePages } from "#db/site-pages.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminFormPost } from "#test-utils/session.ts";

const expectInvalidCreate = async (
  path: string,
  fields: Record<string, string>,
  error: string,
): Promise<void> => {
  const { response } = await adminFormPost(path, fields);
  const html = await expectFormError(response, error);
  // Every create page shows a refused create's error above its form.
  const formAt = html.indexOf(`action="${path}"`);
  expect(formAt).toBeGreaterThan(0);
  expect(html.indexOf(error)).toBeGreaterThan(0);
  expect(html.indexOf(error)).toBeLessThan(formAt);
};

describeWithEnv("server (Site content forms)", { db: true }, () => {
  it("News create shows its validation error above the new form", async () => {
    await expectInvalidCreate(
      "/admin/site/news",
      { name: "" },
      "Post Name is required",
    );
    expect(await hasNewsPosts()).toBe(false);
  });

  it("Site Page create shows its validation error above the new form", async () => {
    await expectInvalidCreate(
      "/admin/site/pages",
      { slug: "no-name" },
      "Page Name is required",
    );
    expect(
      (await sitePages.getAll()).some((page) => page.slug === "no-name"),
    ).toBe(false);
  });
});
