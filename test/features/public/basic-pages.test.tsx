import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { contactPage, publicSitePage } from "#features/public/basic-pages.tsx";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import { registerPublicTemplateHooks } from "#test/ui/templates/helpers.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { withSetting } from "#test-utils/settings.ts";

/** The nav a public page test needs: fixed links on, no operator pages. */
const nav = (): PublicNavProps => ({
  hasContact: true,
  hasNews: false,
  hasOrder: false,
  hasReviews: false,
  hasTerms: true,
  listingsNav: { kind: "default" },
  pages: {
    currentChildren: [],
    rootPageNodes: [],
    submenuLevels: [],
  },
});

describe("the public contact page", () => {
  beforeAll(setupAdminPageTest);
  registerPublicTemplateHooks();

  it("renders the shared contact email field and message box", async () => {
    // A per-request saved-form slot: another suite's contact POST cannot
    // leave an "email" value behind, so the echo would appear here if the
    // slot leaked across requests.
    const html = await withSetting({ website_title: "Teeside Walks" }, () =>
      withRequestContext(() =>
        contactPage({
          botpoisonPublicKey: "",
          formActive: true,
          nav: nav(),
        }),
      ),
    );

    expectIncludesAll(html, [
      "<title>Contact - Teeside Walks</title>",
      "<h2>Send us a message</h2>",
      'action="/contact"',
      `<label>Your email address<span aria-hidden="true" class="field-requirement">*</span><span class="visually-hidden">Required</span><input autocomplete="email" maxlength="${MAX_INPUT_LENGTH}" name="email" required type="email"></label>`,
      `<textarea maxlength="${MAX_TEXTAREA_LENGTH}" name="message" required></textarea>`,
      `<button type="submit">Send message</button>`,
    ]);
  });

  it("loads the contact script only when a botpoison key is configured", () => {
    const withKey = contactPage({
      botpoisonPublicKey: "pk_example",
      formActive: true,
      nav: nav(),
    });

    expectIncludesAll(withKey, [
      '<script defer src="/contact.js"></script>',
      'data-botpoison-public-key="pk_example"',
    ]);

    const withoutKey = contactPage({
      botpoisonPublicKey: "",
      formActive: true,
      nav: nav(),
    });

    assert(!withoutKey.includes("/contact.js"));
    assert(!withoutKey.includes("data-botpoison-public-key"));
  });

  it("keeps the form off when the contact form is disabled", () => {
    const html = contactPage({
      botpoisonPublicKey: "",
      formActive: false,
      nav: nav(),
    });

    assertStringIncludes(html, "<title>Contact</title>");
    assert(!html.includes('action="/contact"'));
    assert(!html.includes("Send us a message"));
    assert(!html.includes("/admin/login"));
    assert(!html.includes('<div class="prose">'));
  });

  it("prefixes the contact title with the site title", async () => {
    const html = await withSetting({ website_title: "Teeside Walks" }, () =>
      contactPage({
        botpoisonPublicKey: "",
        formActive: false,
        nav: nav(),
      }),
    );

    assertStringIncludes(html, "<title>Contact - Teeside Walks</title>");
    expect(html).not.toContain("<h1>Teeside Walks</h1>");
  });

  it("shows the site's contact text as markdown prose", () => {
    const html = contactPage({
      botpoisonPublicKey: "",
      content: "## Find us\nCall first.",
      formActive: false,
      nav: nav(),
    });

    expectIncludesAll(html, [
      '<div class="prose"><h2>Find us</h2>',
      "Call first.",
    ]);
  });
});

describe("the public home page", () => {
  beforeAll(setupAdminPageTest);
  registerPublicTemplateHooks();

  it("renders the site title in the head, its content, and the login footer", async () => {
    const html = await withSetting({ website_title: "Teeside Walks" }, () =>
      publicSitePage("home", nav(), "# Welcome\nEnjoy."),
    );

    assertStringIncludes(html, "<title>Teeside Walks</title>");
    assert(!html.includes("<title>Home"));
    expect(html).not.toContain("<h1>Teeside Walks</h1>");
    expectIncludesAll(html, [
      '<div class="prose"><h1>Welcome</h1>',
      "Enjoy.",
      'href="/admin/login"',
    ]);
  });

  it("falls back to the bare title and the no-content note", () => {
    const html = publicSitePage("home", nav(), "");

    assertStringIncludes(html, "<title>Home</title>");
    assert(!html.includes("<title>Home - "));
    assertStringIncludes(html, "<em>No content.</em>");
    expect(html).not.toMatch(/<h1/);
  });

  it("labels the terms page by the site's dictionary title", async () => {
    const html = await withSetting({ website_title: "Teeside Walks" }, () =>
      publicSitePage("terms", nav(), "Be kind."),
    );

    assertStringIncludes(
      html,
      "<title>Terms &amp; Conditions - Teeside Walks</title>",
    );
    expect(html).not.toContain("<h1>Teeside Walks</h1>");
  });
});
