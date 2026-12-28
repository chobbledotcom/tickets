import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hasNewsPostsPart } from "#features/news/db.ts";
import { sitePages } from "#features/site-pages/db.ts";
import {
  expectRedirectWithFlash,
  followRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { adminFormPost } from "#test-utils/session.ts";

const expectInvalidCreate = async (
  path: string,
  fields: Record<string, string>,
  error: string,
): Promise<void> => {
  const { cookie, response } = await adminFormPost(path, fields);
  expectRedirectWithFlash(`${path}/new`, error, false)(response);
  const { handleRequest } = await import("#routes");
  const page = await followRedirectWithFlash(response, handleRequest, cookie);
  const html = await expectHtmlResponse(page, 200);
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
    expect(await readTestPart(hasNewsPostsPart())).toBe(false);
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
