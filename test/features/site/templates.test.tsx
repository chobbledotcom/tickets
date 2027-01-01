import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, it } from "@std/testing/bdd";
import {
  adminSiteContactPage,
  adminSiteHomePage,
  adminSiteOrderPage,
} from "#features/site/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { enableFeature } from "#test-utils/settings.ts";

const homePage = (...args: Parameters<typeof adminSiteHomePage>): string =>
  withOwnerRole(() => adminSiteHomePage(...args));
const contactPage = (
  ...args: Parameters<typeof adminSiteContactPage>
): string => withOwnerRole(() => adminSiteContactPage(...args));
const orderPage = (...args: Parameters<typeof adminSiteOrderPage>): string =>
  withOwnerRole(() => adminSiteOrderPage(...args));

describeWithEnv("site editor pages", { db: true }, () => {
  beforeAll(setupAdminPageTest);

  it("the home page shows both boxes carrying the stored values", () => {
    const html = homePage("My site", "Welcome!");
    expectIncludesAll(html, [
      'value="My site"',
      "Welcome!",
      'name="websiteTitle"',
      'name="homepageText"',
      'action="/admin/site"',
    ]);
    assert(!html.includes("Show reviews"));
  });

  it("every site editor page links its guide chapter", () => {
    const pages = [
      homePage("", ""),
      contactPage("", {
        botpoisonEnabled: false,
        enabled: false,
        hasBusinessEmail: true,
      }),
      orderPage("", {
        enabled: false,
        listingCount: 0,
      }),
    ];
    for (const html of pages) {
      assertStringIncludes(html, 'href="/admin/guide#public-site"');
    }
  });

  it("the contact page shows its text box, its toggle, and the spam note", () => {
    const html = contactPage("Email us", {
      botpoisonEnabled: false,
      enabled: false,
      hasBusinessEmail: true,
    });
    expectIncludesAll(html, [
      "Email us",
      'name="contactPageText"',
      'action="/admin/site/contact"',
      // The toggle posts to its own route with a checkbox the route reads.
      'action="/admin/site/contact/form"',
    ]);
    const toggle = inputNamed(html, "contactFormEnabled");
    expectIncludesAll(toggle, ['type="checkbox"', 'value="true"']);
    // The box and its label stay one space apart, not glued.
    expect(html).toMatch(
      /name="contactFormEnabled"[^>]*>\s+Enable contact form/,
    );
    assertStringIncludes(html, "submissions are accepted without a spam check");
    assert(!html.includes("to receive contact form messages"));
    // The env-key names sit one space apart, not glued.
    expectIncludesAll(html, [
      "and <code>BOTPOISON_SECRET_KEY</code>",
      'class="prose"',
    ]);
  });

  it("the contact page names Botpoison when it is active", () => {
    const html = contactPage("", {
      botpoisonEnabled: true,
      enabled: false,
      hasBusinessEmail: true,
    });
    assertStringIncludes(html, "Botpoison is active.");
    assert(!html.includes("without a spam check"));
  });

  it("the contact page asks for a business email when none is set", () => {
    const html = contactPage("", {
      botpoisonEnabled: false,
      enabled: false,
      hasBusinessEmail: false,
    });
    assertStringIncludes(html, "to receive contact form messages");
  });

  it("the order page greys the intro until the order page is on", () => {
    const off = orderPage("Before you book, note:", {
      enabled: false,
      listingCount: 2,
    });
    expectIncludesAll(off, [
      "Before you book, note:",
      'name="orderIntroText"',
      'action="/admin/site/order/toggle"',
    ]);
    assertStringIncludes(inputNamed(off, "orderIntroText"), "disabled");
    assert(!off.includes('action="/admin/site/order"'));
    const toggle = inputNamed(off, "orderEnabled");
    expectIncludesAll(toggle, ['type="checkbox"', 'value="true"']);
    assert(!toggle.includes("checked"));
    // The box and its label stay one space apart, not glued.
    expect(off).toMatch(/name="orderEnabled"[^>]*>\s+Enable order page/);
    assertStringIncludes(off, 'class="prose"');

    const on = orderPage("Before you book, note:", {
      enabled: true,
      listingCount: 2,
    });
    assertStringIncludes(inputNamed(on, "orderEnabled"), "checked");
    expectIncludesAll(on, [
      'action="/admin/site/order"',
      'action="/admin/site/order/toggle"',
    ]);
    assert(!inputNamed(on, "orderIntroText").includes("disabled"));
  });

  it("the order page counts the listings it will show", () => {
    const two = orderPage("", {
      enabled: false,
      listingCount: 2,
    });
    assertStringIncludes(two, "2 listings will be shown on the order page.");
    const one = orderPage("", {
      enabled: false,
      listingCount: 1,
    });
    assertStringIncludes(one, "1 listing will be shown on the order page.");
  });

  it("the order page warns when no listing can appear yet", () => {
    const html = orderPage("", {
      enabled: false,
      listingCount: 0,
    });
    expectIncludesAll(html, [
      "You have no bookable listings yet.",
      // The warning's own link, with its words one space apart.
      'href="/admin/">Create a listing</a> for it',
    ]);
    assert(!html.includes("will be shown on the order page"));
  });

  it("each editor opens the Site nav section with its landing link lit", async () => {
    await enableFeature("site");
    for (const html of [
      homePage("", ""),
      contactPage("", {
        botpoisonEnabled: false,
        enabled: false,
        hasBusinessEmail: true,
      }),
      orderPage("", {
        enabled: false,
        listingCount: 1,
      }),
    ]) {
      assertStringIncludes(html, '<a class="active" href="/admin/site">');
    }
  });
});
