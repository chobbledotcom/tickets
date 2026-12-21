/**
 * Every image-backed record kind in `IMAGE_ORDERS` shares the same image-tab
 * contract:
 * - Storage off: tab link hidden, GET 404, POST link and upload show the edit page
 *   with "File storage is not configured."
 * - Storage on: panel form actions match record paths, linking saves chosen order
 *   and logs activity, invalid or unknown image ids show an error,
 *   multipart upload attaches & logs activity (on kinds with inline upload),
 *   and missing records answer 404.
 *
 * Keyed by `IMAGE_ORDERS` so any new image-backed record kind fails compilation
 * until covered here.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { IMAGE_ORDERS } from "#shared/ordered-lists.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import {
  addGroup,
  addListing,
  openShop,
  type Shop,
  uploadImage,
} from "#test/blackbox/seed.ts";
import { followTo, formToken } from "#test/blackbox/settings.ts";
import {
  seedNews,
  seedSitePage,
  seedStockItem,
  seedStockLocation,
} from "#test/blackbox/shop-subjects.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withStorageDisabled } from "#test-utils/mocks.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { makeTestPng } from "#test-utils/test-image.ts";

type ImageKind = keyof typeof IMAGE_ORDERS;

interface ImageSubject {
  hasUpload: boolean;
  missingPath: string;
  name: string;
  recordPath: string;
}

/** Send a multipart PNG upload through `app`, preserving session and flash cookies. */
const uploadMultipart = async (
  app: App,
  path: string,
  csrfToken: string,
  name: string,
): Promise<Page> => {
  const form = new FormData();
  form.append("csrfToken", csrfToken);
  form.append("name", name);
  form.append("altText", `Alt ${name}`);
  form.append(
    "image",
    new File([new Uint8Array(await makeTestPng(80, 60))], `${name}.png`, {
      type: "image/png",
    }),
  );
  return app.postMultipart(path, form);
};

/** Seed one record of every `IMAGE_ORDERS` kind in `shop`. */
const seedAllImageSubjects = async ({
  api,
  app,
}: Shop): Promise<Record<ImageKind, ImageSubject>> => {
  const groupId = await addGroup(api, "Img Group");
  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Img Show",
  });
  const newsId = await seedNews(app, "Img News");
  const pageId = await seedSitePage(api, "Img Page", "img-page");
  const locId = await seedStockLocation(api, "IMG-L1", "Img Shelf");
  const itemId = await seedStockItem(api, locId, "IMG-I1", "Img Item");

  return {
    group: {
      hasUpload: true,
      missingPath: "/admin/groups/999999",
      name: "Img Group",
      recordPath: `/admin/groups/${groupId}`,
    },
    listing: {
      hasUpload: false,
      missingPath: "/admin/listing/999999",
      name: "Img Show",
      recordPath: `/admin/listing/${listing.id}`,
    },
    news: {
      hasUpload: true,
      missingPath: "/admin/site/news/999999",
      name: "Img News",
      recordPath: `/admin/site/news/${newsId}`,
    },
    page: {
      hasUpload: true,
      missingPath: "/admin/site/pages/999999",
      name: "Img Page",
      recordPath: `/admin/site/pages/${pageId}`,
    },
    stock_item: {
      hasUpload: true,
      missingPath: "/admin/stock/items/999999",
      name: "Img Item",
      recordPath: `/admin/stock/items/${itemId}`,
    },
    stock_location: {
      hasUpload: true,
      missingPath: "/admin/stock/locations/999999",
      name: "Img Shelf",
      recordPath: `/admin/stock/locations/${locId}`,
    },
  };
};

const ALL_KINDS = Object.keys(IMAGE_ORDERS) as ImageKind[];

const linkedImageIds = (page: Page): string[] =>
  [...page.html.matchAll(/data-sortable-anchor="(\d+)"/g)].map(
    (match) => match[1]!,
  );

describeWithEnv(
  "blackbox > item images (storage off)",
  { db: true, storage: "local" },
  () => {
    it("hides the Images tab, answers 404 on GET and 503 on POST, and writes nothing", async () => {
      const shop = await openShop();
      const { api, app } = shop;
      const csrfToken = await formToken(app);
      const subjects = await seedAllImageSubjects(shop);
      // Seed a real library image before turning storage off so linking tests the storage gate, not missing-id.
      const existing = await uploadImage(api, "Stored");

      await withStorageDisabled(async () => {
        for (const kind of ALL_KINDS) {
          const subject = subjects[kind];
          const editPage = await app.get(`${subject.recordPath}/edit`);
          expect(editPage.status, `${kind}: edit page`).toBe(200);
          expect(editPage.html, `${kind}: hides Images tab`).not.toContain(
            `href="${subject.recordPath}/images"`,
          );

          expect(
            (await app.get(`${subject.recordPath}/images`)).status,
            `${kind}: GET images 404`,
          ).toBe(404);

          const linkRes = await app.postRaw(`${subject.recordPath}/images`, {
            csrfToken,
            imageIds: String(existing.id),
          });
          await followTo(
            app,
            linkRes,
            `${subject.recordPath}/edit`,
            "File storage is not configured.",
            "error",
            503,
          );

          if (subject.hasUpload) {
            const upRes = await uploadMultipart(
              app,
              `${subject.recordPath}/images/upload`,
              csrfToken,
              "Blocked",
            );
            await followTo(
              app,
              upRes,
              `${subject.recordPath}/edit`,
              "File storage is not configured.",
              "error",
              503,
            );
          }
        }
      });

      // Re-enabling storage confirms neither link nor upload persisted onto any record.
      for (const kind of ALL_KINDS) {
        const page = await app.get(`${subjects[kind].recordPath}/images`);
        expect(linkedImageIds(page), `${kind}: no images linked`).toEqual([]);
        expect(page.html, `${kind}: blocked upload not created`).not.toContain(
          "Blocked",
        );
      }
    });
  },
);

/** Exercise storage-on image panel, linking, validation, upload, and 404s for one record kind. */
const verifyStorageOnKind = async (
  app: App,
  csrfToken: string,
  kind: ImageKind,
  subject: ImageSubject,
  imageIds: readonly [number, number],
): Promise<void> => {
  const [firstId, secondId] = imageIds;
  const imagesPath = `${subject.recordPath}/images`;

  const initial = await app.get(imagesPath);
  expect(initial.status, `${kind}: GET images 200`).toBe(200);
  expect(initial.html, `${kind}: link form action`).toContain(
    `action="${imagesPath}"`,
  );
  if (subject.hasUpload) {
    expect(initial.html, `${kind}: upload form action`).toContain(
      `action="${imagesPath}/upload"`,
    );
    expect(initial.html, `${kind}: library offers First`).toContain("First");
    expect(initial.html, `${kind}: library offers Second`).toContain("Second");
  }

  const linked = await app.postRaw(imagesPath, {
    csrfToken,
    imageIds: [String(secondId), String(firstId)],
  });
  const linkedPage = await followTo(app, linked, imagesPath, "Images updated");
  expect(linkedImageIds(linkedPage), `${kind}: linked order`).toEqual([
    String(secondId),
    String(firstId),
  ]);

  for (const [bad, status] of [
    ["not-an-id", 422],
    ["999999", 409],
  ] as const) {
    const refused = await app.postRaw(imagesPath, {
      csrfToken,
      imageIds: bad,
    });
    const afterRefusal = await followTo(
      app,
      refused,
      imagesPath,
      "An image is not available. Open the page again and choose from the images shown.",
      "error",
      status,
    );
    expect(
      linkedImageIds(afterRefusal),
      `${kind}: order kept after ${bad}`,
    ).toEqual([String(secondId), String(firstId)]);
  }

  if (subject.hasUpload) {
    const uploadName = `Shot ${kind}`;
    const uploaded = await uploadMultipart(
      app,
      `${imagesPath}/upload`,
      csrfToken,
      uploadName,
    );
    const uploadedPage = await followTo(
      app,
      uploaded,
      imagesPath,
      "Image uploaded",
    );
    // Verify the uploaded image is actually attached inside the linked-images sortable list (not merely in the library picker).
    expect(
      linkedImageIds(uploadedPage),
      `${kind}: uploaded attached`,
    ).toHaveLength(3);
    const linkedTable = pageRoot(uploadedPage).querySelector("[data-sortable]");
    expect(linkedTable?.textContent ?? "", `${kind}: uploaded row`).toContain(
      uploadName,
    );
  }

  expect(
    (await app.postRaw(`${subject.missingPath}/images`, { csrfToken })).status,
    `${kind}: missing record link 404`,
  ).toBe(404);
  if (subject.hasUpload) {
    expect(
      (
        await uploadMultipart(
          app,
          `${subject.missingPath}/images/upload`,
          csrfToken,
          "Ghost",
        )
      ).status,
      `${kind}: missing record upload 404`,
    ).toBe(404);
  }
};

describeWithEnv(
  "blackbox > item images (storage on)",
  { db: true, storage: "local" },
  () => {
    it("renders panel forms, links in chosen order, rejects invalid ids, uploads, logs activity, and 404s missing records", async () => {
      const shop = await openShop();
      const { api, app } = shop;
      const csrfToken = await formToken(app);
      const subjects = await seedAllImageSubjects(shop);
      const first = await uploadImage(api, "First");
      const second = await uploadImage(api, "Second");

      for (const kind of ALL_KINDS) {
        await verifyStorageOnKind(app, csrfToken, kind, subjects[kind], [
          first.id,
          second.id,
        ]);
      }

      // Verify activity logs across all kinds.
      const entries = await activityLogEntries(app);
      for (const kind of ALL_KINDS) {
        const subject = subjects[kind];
        expect(entries, `${kind}: link activity`).toContain(
          `Images updated for ${kind} '${subject.name}'`,
        );
        if (subject.hasUpload) {
          expect(entries, `${kind}: upload activity`).toContain(
            `Image 'Shot ${kind}' uploaded for ${kind} '${subject.name}'`,
          );
        }
      }
    });
  },
);
