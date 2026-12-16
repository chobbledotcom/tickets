import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  getNewsPostEditForm,
  getNewsPostForm,
} from "#routes/admin/news-form.ts";
import {
  getSitePageEditForm,
  getSitePageForm,
} from "#routes/admin/site-pages-form.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

await allEnglishMessages();

describe("content form fields", () => {
  it("builds site-page create fields in order with declared caps and switch copy", () => {
    const fields = getSitePageForm().fields;
    expect(fields.map((f) => f.name)).toEqual([
      "name",
      "slug",
      "metaTitle",
      "metaDescription",
      "hidden",
      "content",
    ]);

    const byName = new Map(fields.map((f) => [f.name, f]));
    expect(byName.get("name")).toEqual({
      label: "Page Name",
      maxlength: MAX_INPUT_LENGTH,
      name: "name",
      required: true,
      type: "text",
    });
    expect(byName.get("metaTitle")).toMatchObject({
      maxlength: 64,
      required: false,
      type: "text",
    });
    expect(byName.get("metaDescription")).toMatchObject({
      maxlength: 160,
      required: false,
      type: "text",
    });
    expect(byName.get("hidden")).toMatchObject({
      hint: "A hidden page stays off menus and the sitemap. We ask search engines not to list it. Anyone with its direct link can still open it.",
      label: "Hidden",
      options: [{ label: "Keep this page off menus", value: "1" }],
      type: "checkbox-group",
    });
    expect(byName.get("content")).toMatchObject({
      hintHtml:
        '<a href="/admin/formatting" target="_blank" rel="noopener">Formatting help</a>',
      markdown: true,
      maxlength: MAX_TEXTAREA_LENGTH,
      required: false,
      type: "textarea",
    });
  });

  it("builds news create and edit forms with a plain multiline snippet and edit-only public link", () => {
    const createFields = getNewsPostForm().fields;
    expect(createFields.map((f) => f.name)).toEqual([
      "name",
      "metaTitle",
      "metaDescription",
      "snippet",
      "content",
    ]);
    const snippet = createFields.find((f) => f.name === "snippet");
    expect(snippet).toMatchObject({
      maxlength: 500,
      required: false,
      type: "textarea",
    });
    expect(snippet).not.toHaveProperty("markdown");

    const editSlug = getNewsPostEditForm().fields[1] as {
      publicLinkPath?: (slug: string) => string;
    };
    expect(editSlug.publicLinkPath?.("spring-launch")).toBe(
      "/news/spring-launch",
    );
  });

  it("attaches publicLinkPath to the edit slug only", () => {
    const createSlug = getSitePageForm().fields[1] as {
      publicLinkPath?: (slug: string) => string;
    };
    const editSlug = getSitePageEditForm().fields[1] as {
      publicLinkPath?: (slug: string) => string;
    };
    expect(Object.keys(createSlug)).not.toContain("publicLinkPath");
    expect(editSlug.publicLinkPath?.("abc")).toBe("/page/abc");
  });
});
