import { assert } from "@std/assert";
import { it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import { assertAdminHtml } from "#test-utils/assertions/html.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv("integration: header image in layout", { db: true }, () => {
  it("no header image rendered by default", async () => {
    const html = await assertAdminHtml("/admin/settings");
    assert(!html.includes('class="header-image"'));
  });

  it("header image rendered in page when set via DB", async () => {
    await settings.update.headerImageUrl("my-header.jpg");

    const response = await adminGet("/admin/settings");
    await expectHtmlResponse(
      response,
      200,
      'class="header-image"',
      "/image/my-header.jpg",
    );
  });

  it("header image removed from page after clearing", async () => {
    await settings.update.headerImageUrl("temp-header.jpg");
    await settings.update.headerImageUrl("");

    const html = await assertAdminHtml("/admin/settings");
    assert(!html.includes('class="header-image"'));
  });
});
