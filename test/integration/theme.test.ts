import { assert, assertStringIncludes } from "@std/assert";
import { it as test } from "@std/testing/bdd";
import { handleRequest } from "#routes";
import { expectFlashRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockRequest } from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("integration: theme settings", { db: true }, () => {
  test("default theme is light", async () => {
    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="light"');
  });

  test("changing theme to dark via admin settings", async () => {
    const { response } = await adminFormPost("/admin/settings/theme", {
      theme: "dark",
    });
    await expectFlashRedirect(
      "/admin/settings?form=settings-theme#settings-theme",
      "Site appearance updated",
    )(response);
  });

  test("saves and clears the booking button text", async () => {
    await adminFormPost("/admin/settings/theme", {
      bookNowText: "Get tickets",
      theme: "light",
    });

    const saved = await adminGet("/admin/settings");
    assertStringIncludes(await saved.text(), 'value="Get tickets"');

    await adminFormPost("/admin/settings/theme", {
      bookNowText: "",
      theme: "light",
    });

    const cleared = await adminGet("/admin/settings");
    assert(!(await cleared.text()).includes('value="Get tickets"'));
  });

  test("dark theme is reflected in HTML after changing", async () => {
    await adminFormPost("/admin/settings/theme", { theme: "dark" });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="dark"');
  });

  test("dark theme is reflected on public pages", async () => {
    await enablePublicSite();
    await adminFormPost("/admin/settings/theme", { theme: "dark" });

    const response = await handleRequest(mockRequest("/"));
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="dark"');
  });

  test("switching back to light theme", async () => {
    await adminFormPost("/admin/settings/theme", { theme: "dark" });
    await adminFormPost("/admin/settings/theme", { theme: "light" });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, 'data-theme="light"');
  });

  test("links are not underlined by default (no data-underline-links)", async () => {
    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assert(!html.includes("data-underline-links"));
  });

  test("enabling underline links adds data-underline-links to the page", async () => {
    await adminFormPost("/admin/settings/theme", {
      theme: "light",
      underlineLinks: "true",
    });

    const response = await adminGet("/admin/settings");
    const html = await response.text();
    assertStringIncludes(html, "data-underline-links");
  });

  test("underline links setting is reflected on public pages", async () => {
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
