import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("integration: theme settings", { db: true }, () => {
  it("default theme is light", async () => {
    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="light"');
  });

  it("changing theme to dark via admin settings", async () => {
    const { response } = await adminFormPost("/admin/settings/theme", {
      theme: "dark",
    });
    await expectFlashRedirect(
      "/admin/settings/appearance?form=settings-theme#settings-theme",
      "Theme set to dark",
    )(response);
  });

  it("dark theme is reflected in HTML after changing", async () => {
    await adminFormPost("/admin/settings/theme", { theme: "dark" });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="dark"');
  });

  it("dark theme is reflected on public pages", async () => {
    await enablePublicSite();
    await adminFormPost("/admin/settings/theme", { theme: "dark" });

    const response = await handleRequest(mockRequest("/"));
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="dark"');
  });

  it("switching back to light theme", async () => {
    await adminFormPost("/admin/settings/theme", { theme: "dark" });
    await adminFormPost("/admin/settings/theme", { theme: "light" });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="light"');
  });

  it("links are not underlined by default (no data-underline-links)", async () => {
    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assert(!html.includes("data-underline-links"));
  });

  it("enabling underline links adds data-underline-links to the page", async () => {
    await adminFormPost("/admin/settings/theme", {
      theme: "light",
      underlineLinks: "true",
    });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, "data-underline-links");
  });

  it("underline links setting is reflected on public pages", async () => {
    await enablePublicSite();
    await adminFormPost("/admin/settings/theme", {
      theme: "light",
      underlineLinks: "true",
    });

    const response = await handleRequest(mockRequest("/"));
    const html = await response.text();
    assertStringIncludes(html, "data-underline-links");
  });
});
