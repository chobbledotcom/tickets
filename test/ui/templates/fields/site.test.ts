import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { SITE_PAGE_FORMS, siteHomeForm } from "#templates/fields/site.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** The box names each site form offers, in order. */
const fieldNames = (form: { fields: ReadonlyArray<{ name: string }> }) =>
  form.fields.map((field) => field.name);

describe("site editor forms", () => {
  it("the home form offers the title box and the homepage text box", () => {
    expect(fieldNames(siteHomeForm)).toEqual(["websiteTitle", "homepageText"]);
    const title = siteHomeForm.fields[0]!;
    expect(title.maxlength).toBe(MAX_INPUT_LENGTH);
    const html = siteHomeForm.render();
    expectIncludesAll(html, [
      "Website title",
      `Used in browser tab titles and feeds (max ${MAX_INPUT_LENGTH} characters).`,
      // The id ties the label to the box, and the browser must not offer
      // saved site-login values for a page title.
      'id="website_title"',
      'autocomplete="off"',
      "Homepage text",
      'placeholder="Welcome to our site..."',
      "data-markdown-preview",
    ]);
  });

  it("the contact, listings, news, order, and reviews forms each offer their one markdown text box", () => {
    const { contact, listings, news, order, reviews } = SITE_PAGE_FORMS;
    expect(fieldNames(contact.text.form)).toEqual(["contactPageText"]);
    assertStringIncludes(contact.text.form.render(), "Contact page text");
    expect(fieldNames(listings.text.form)).toEqual(["listingsIntroText"]);
    expect(fieldNames(news.text.form)).toEqual(["newsIntroText"]);
    expect(fieldNames(order.text.form)).toEqual(["orderIntroText"]);
    expect(fieldNames(reviews.text.form)).toEqual(["reviewsIntroText"]);
    for (const form of [
      contact.text.form,
      listings.text.form,
      news.text.form,
      order.text.form,
      reviews.text.form,
    ]) {
      expect(form.fields[0]!.maxlength).toBe(MAX_TEXTAREA_LENGTH);
      // Markdown boxes carry the live preview control plain text areas lack.
      assertStringIncludes(form.render(), "data-markdown-preview");
    }
  });
});
