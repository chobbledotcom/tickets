import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminImageDeletePage,
  adminImageEditPage,
  adminImageNewPage,
  getImagePages,
  type ImageEditContent,
  ItemImagesPanel,
  imageEditBody,
} from "#features/images/templates.tsx";
import { IMAGE_ORDERS } from "#shared/ordered-lists/lists.ts";
import { nonEmptyString } from "#shared/validation/string.ts";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { withStorageDisabled, withStorageEnabled } from "#test-utils/mocks.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import type { Image } from "#types";

const image = (id: number, name: string): Image => ({
  altText: `Alt ${name}`,
  deletePending: false,
  filename: nonEmptyString(`${name.toLowerCase()}.webp`),
  filenameThumb: nonEmptyString(`${name.toLowerCase()}-thumb.webp`),
  id,
  name,
});

/** Images named Image 1 ... Image `count`, so a test can name the thumbnail
 *  that changes over to a late load. */
const images = (count: number): Image[] =>
  Array.from({ length: count }, (_, index) =>
    image(index + 1, `Image ${index + 1}`),
  );

/** The admin page rule: the first nine image thumbnails of a page load with
 *  it. From the tenth thumbnail, the browser waits until the reader scrolls
 *  near it. */
const EAGER_THUMBNAILS_PER_PAGE = 9;

/** How each image thumbnail of the page loads, in the order the page shows it:
 *  true when the browser waits to load the thumbnail. */
const lazyThumbnails = (html: string): boolean[] =>
  html
    .split("<img ")
    .slice(1)
    .map((rest) => rest.slice(0, rest.indexOf(">")))
    .filter((tag) => tag.includes('class="image-library-thumb"'))
    .map((tag) => tag.includes('loading="lazy"'));

/** Check the page rule over every thumbnail the page shows: the page renders
 *  `count` thumbnails, the first nine load with it, and each later thumbnail
 *  waits for the scroll. */
const expectThumbnailRule = (html: string, count: number): void =>
  expect(lazyThumbnails(html)).toEqual(
    Array.from(
      { length: count },
      (_, position) => position >= EAGER_THUMBNAILS_PER_PAGE,
    ),
  );

/** The image library page for `images`, rendered with file storage on. */
const libraryPage = (images: Image[]): string =>
  withStorageEnabled(() =>
    withOwnerRole(() => getImagePages().listPage(images)),
  );

/** The full edit page for one image's content, rendered with storage on. */
const editPage = (content: ImageEditContent): string =>
  withStorageEnabled(() => withOwnerRole(() => adminImageEditPage(content)));

describe("admin image templates", () => {
  beforeAll(setupAdminPageTest);

  it("renders the library grid and hides edit actions in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = libraryPage([image(7, "Hero")]);

    expectIncludesAll(html, [
      '<li class="image-library-item">',
      '<h2 class="image-library-name">Hero</h2>',
      "/image/hero-thumb.webp",
    ]);
    // Read-only sessions get no edit link, no new-image link, and so no item
    // the modal can open.
    expect(html).not.toMatch(
      /href="\/admin\/images\/(?:7\/edit|new)"|data-image-edit-id/,
    );
  });

  it("renders each library image as one real edit link", () => {
    const html = libraryPage([image(7, "Hero")]);

    expectIncludesAll(html, [
      '<ul class="image-library-grid" data-image-library data-modal-loading="Loading…">',
      '<a class="image-library-open" data-image-edit-id="7" data-image-edit-name="Hero" href="/admin/images/7/edit">',
      '<h2 class="image-library-name">Hero</h2>',
      '<img alt="Alt Hero" class="image-library-thumb" src="/image/hero-thumb.webp">',
      '<p class="image-library-alt" tabindex="0">Alt Hero</p>',
    ]);
    // The library no longer renders a table row.
    assert(!html.includes("<table"));
  });

  it("renders an image with no alt text without an alt box", () => {
    const html = libraryPage([{ ...image(4, "No alt"), altText: "" }]);

    assert(!html.includes("image-library-alt"));
  });

  it("renders the thumbnail from the image thumbnail filename", () => {
    const html = libraryPage([image(8, "Poster")]);

    assertStringIncludes(
      html,
      '<img alt="Alt Poster" class="image-library-thumb" src="/image/poster-thumb.webp">',
    );
    assert(!html.includes("/image/poster.webp"));
    expectIncludesAll(html, [
      '<a class="active" href="/admin/images">',
      'href="/admin/guide#images"',
    ]);
  });

  it("lazy-loads library thumbnails from the tenth image on the page", () => {
    const html = libraryPage(images(12));

    expectThumbnailRule(html, 12);
    expectIncludesAll(html, [
      '<img alt="Alt Image 9" class="image-library-thumb" src="/image/image 9-thumb.webp">',
      '<img alt="Alt Image 10" class="image-library-thumb" loading="lazy" src="/image/image 10-thumb.webp">',
    ]);
  });

  it("loads every library thumbnail with the page at nine images", () => {
    expectThumbnailRule(libraryPage(images(9)), 9);
  });

  it("renders the empty-library message when there are no images", () => {
    assertStringIncludes(libraryPage([]), "No images yet.");
  });

  it("hides the image library table and actions when storage is disabled", () => {
    withStorageDisabled(() => {
      const html = withOwnerRole(() =>
        getImagePages().listPage([image(8, "Poster")]),
      );
      assertStringIncludes(
        html,
        '<p class="notice">File storage is not configured.</p>',
      );
      assert(!html.includes('href="/admin/images/new"'));
      assert(!html.includes("/image/poster-thumb.webp"));
      assert(!html.includes("Poster"));
    });
  });

  const newImageWithError = () =>
    withRequestContext(() => withOwnerRole(() => adminImageNewPage()), {
      flash: { error: "Upload failed" },
    });

  it("renders the new image upload form", async () => {
    const html = await withStorageEnabled(newImageWithError);
    expectIncludesAll(html, [
      "Upload failed",
      'action="/admin/images"',
      'enctype="multipart/form-data"',
      '<a class="active" href="/admin/images">',
      '<input maxlength="250" name="name" required type="text">',
      '<input maxlength="250" name="altText" type="text">',
      '<input accept="image/jpeg,image/png,image/webp" name="image" type="file">',
      "/icons.svg#save",
    ]);
  });

  it("renders the new image disabled state when storage is disabled", async () => {
    const html = await withStorageDisabled(newImageWithError);
    expectIncludesAll(html, [
      "Upload failed",
      "File storage is not configured.",
    ]);
    assert(!html.includes('enctype="multipart/form-data"'));
    assert(!html.includes('name="image"'));
  });

  it("renders one edit body for the full page and the modal", () => {
    const content = {
      image: image(3, "Poster"),
      options: [
        { active: true, id: 4, label: "Listing A", type: "listing" as const },
      ],
      selected: new Set<string>(),
    };
    const body = String(imageEditBody(content));
    const page = editPage(content);

    // The page carries exactly the body the modal loads.
    assertStringIncludes(page, body);
    expectIncludesAll(body, [
      '<div class="image-library-preview">',
      '<form action="/admin/images/3/edit" autocomplete="off" method="POST">',
      "<legend>Edit Poster</legend>",
      'name="csrfToken"',
      'value="Poster"',
      'value="listing:4"',
    ]);
    expect(body.match(/<h1\b/g) ?? []).toEqual([]);
  });

  it("renders the edit form with its fields and delete action", () => {
    const html = editPage({
      image: image(3, "Poster"),
      options: [
        { active: true, id: 4, label: "Listing A", type: "listing" },
        { active: true, id: 5, label: "Group B", type: "group" },
      ],
      selected: new Set(["group:5"]),
    });

    expectIncludesAll(html, [
      "Edit Poster",
      '<div class="image-library-preview">',
    ]);
    // One preview thumbnail loads with the page.
    expect(lazyThumbnails(html)).toEqual([false]);
    expectIncludesAll(html, [
      'value="Poster"',
      "<h2>Linked items</h2>",
      "This image is linked to 1 item.",
      "<legend>Listings</legend>",
      "<legend>Groups</legend>",
      'value="listing:4"',
      'checked name="imageItems" type="checkbox" value="group:5"',
      '<a class="active" href="/admin/images">',
      '<div class="prose"><h2>Danger zone</h2>',
      'class="btn secondary"',
      "/icons.svg#trash-2",
      'href="/admin/images/3/delete"',
    ]);
  });

  it("renders each kind of linked item set", () => {
    // News posts and pages get their own labelled sections.
    expectIncludesAll(
      editPage({
        image: image(8, "Shared"),
        options: [
          { active: true, id: 1, label: "A post", type: "news" },
          { active: true, id: 2, label: "A page", type: "page" },
        ],
        selected: new Set(["page:2"]),
      }),
      [
        "<legend>Pages</legend>",
        "<legend>News</legend>",
        'value="news:1"',
        'checked name="imageItems" type="checkbox" value="page:2"',
      ],
    );

    // An image linked to listings only names the listings it links.
    const listingsOnly = editPage({
      image: image(6, "Solo"),
      options: [
        { active: true, id: 4, label: "Listing A", type: "listing" },
        { active: false, id: 7, label: "Retired listing", type: "listing" },
      ],
      selected: new Set(["listing:4"]),
    });
    expectIncludesAll(listingsOnly, [
      "<h2>Linked items</h2>",
      "This image is linked to 1 item.",
      "<legend>Listings</legend>",
      '<label class="muted"><input name="imageItems" type="checkbox" value="listing:7"',
    ]);
    expect(listingsOnly.indexOf('value="listing:4"')).toBeLessThan(
      listingsOnly.indexOf('value="listing:7"'),
    );

    // An image with no links says so.
    assertStringIncludes(
      editPage({
        image: image(9, "Unlinked"),
        options: [],
        selected: new Set(),
      }),
      "No listings or groups yet.",
    );
  });

  it("shows six listings and hides the rest behind More listings", () => {
    const html = editPage({
      image: image(10, "Many"),
      options: Array.from({ length: 7 }, (_, index) => ({
        active: true,
        id: index + 1,
        label: `Listing ${index + 1}`,
        type: "listing" as const,
      })),
      selected: new Set(["listing:1"]),
    });
    const moreAt = html.indexOf("<summary>More listings</summary>");
    expect(moreAt).toBeGreaterThan(-1);
    for (const id of [1, 2, 3, 4, 5, 6]) {
      expect(html.indexOf(`value="listing:${id}"`)).toBeLessThan(moreAt);
    }
    expect(html.indexOf('value="listing:7"')).toBeGreaterThan(moreAt);
  });

  it("renders the edit body without a delete action in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const body = withStorageEnabled(() =>
      String(
        imageEditBody({
          image: image(3, "Poster"),
          options: [],
          selected: new Set(),
        }),
      ),
    );

    expectIncludesAll(body, ["<fieldset disabled>", 'value="Poster"']);
    assert(!body.includes("<form"));
    // The delete route refuses a read-only session, so the body names no
    // delete action.
    assert(!body.includes('href="/admin/images/3/delete"'));
    assert(!body.includes("Danger zone"));
  });

  it("renders the delete confirmation page", () => {
    const html = withStorageEnabled(() =>
      withOwnerRole(() => adminImageDeletePage(image(2, "Remove me"), "Nope")),
    );
    expectIncludesAll(html, [
      "Delete Remove me",
      "Nope",
      'action="/admin/images/2/delete"',
      '<a class="active" href="/admin/images">',
      '<button class="danger" type="submit">',
      "Type the image name to confirm",
    ]);
  });

  it("renders item image storage-disabled state", () =>
    withStorageDisabled(() => {
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: [image(1, "Current"), image(2, "Other")],
          linkedImages: [image(1, "Current")],
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      assertStringIncludes(html, "File storage is not configured.");
      assert(!html.includes("Current images"));
      assert(!html.includes('action="/admin/listing/1/images"'));
      assert(!html.includes('name="imageIds"'));
      assert(!html.includes('type="file"'));
    }));

  it("renders linked item images without edit links in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    withStorageEnabled(() => {
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: [image(1, "Current")],
          linkedImages: [image(1, "Current")],
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      expectIncludesAll(html, ["Current", "/image/current-thumb.webp"]);
      assert(!html.includes('href="/admin/images/1/edit"'));
    });
  });

  it("renders empty item image selection and enabled upload form", () =>
    withStorageEnabled(() => {
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: [],
          linkedImages: [],
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      expectIncludesAll(html, [
        "No images linked.",
        "No images yet.",
        'enctype="multipart/form-data"',
        'name="image"',
      ]);
    }));

  it("renders selected item image checkboxes in current item order", () =>
    withStorageEnabled(() => {
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: [
            image(3, "Library"),
            image(2, "Second"),
            image(1, "First"),
          ],
          linkedImages: [image(1, "First"), image(2, "Second")],
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      expectIncludesAll(html, [
        "<legend>Select existing images</legend>",
        "/icons.svg#plus",
      ]);
      const first = html.indexOf('name="imageIds" type="checkbox" value="1"');
      const second = html.indexOf('name="imageIds" type="checkbox" value="2"');
      const library = html.indexOf('name="imageIds" type="checkbox" value="3"');
      expect(first).toBeGreaterThan(-1);
      expect(second).toBeGreaterThan(first);
      expect(library).toBeGreaterThan(second);
    }));

  it("continues the lazy thumbnail count from the linked table into the image picker", () =>
    withStorageEnabled(() => {
      const linked = images(9);
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: linked,
          linkedImages: linked,
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      // Nine linked rows above push the picker past the eager nine, so every
      // picker thumbnail is the tenth image of the page or later.
      expectThumbnailRule(html, 18);
      assertStringIncludes(
        html,
        '<img alt="Alt Image 1" class="image-library-thumb" loading="lazy" src="/image/image 1-thumb.webp">',
      );
    }));

  it("counts picker thumbnails from the linked rows, not from the library size", () =>
    withStorageEnabled(() => {
      const library = images(12);
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: library,
          linkedImages: library.slice(0, 2),
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      // Two linked rows above put the picker entry for Image 8 at position 9.
      expectThumbnailRule(html, 14);
      expectIncludesAll(html, [
        '<img alt="Alt Image 7" class="image-library-thumb" src="/image/image 7-thumb.webp">',
        '<img alt="Alt Image 8" class="image-library-thumb" loading="lazy" src="/image/image 8-thumb.webp">',
      ]);
    }));

  it("starts the picker thumbnail count at the page top with nothing linked", () =>
    withStorageEnabled(() => {
      const html = String(
        ItemImagesPanel({
          action: "/admin/listing/1/images",
          allImages: images(12),
          linkedImages: [],
          reorder: IMAGE_ORDERS.listing.column(1),
          uploadAction: "/admin/listing/1/images/upload",
        }),
      );

      assertStringIncludes(html, "No images linked.");
      expectThumbnailRule(html, 12);
      assertStringIncludes(
        html,
        '<img alt="Alt Image 10" class="image-library-thumb" loading="lazy" src="/image/image 10-thumb.webp">',
      );
    }));
});
