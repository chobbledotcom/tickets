/**
 * The image record: its metadata rule, its upload boundary, and its write
 * commands, called directly against the test database.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getImagesForItem } from "#db/images.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import {
  imageMetadata,
  imageRecord,
  uploadAndCreateImage,
  uploadImageFiles,
} from "#features/images/record.ts";
import { nonEmptyString } from "#shared/validation/string.ts";
import { loggedMessages } from "#test-utils/activity-log.ts";
import {
  imageOnListing,
  imageOnListingAndGroup,
  makeImage,
} from "#test-utils/admin-images.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { pathExists } from "#test-utils/files.ts";
import { getTestStoragePath } from "#test-utils/internal.ts";
import {
  withCdnRejecting,
  withExpectedError,
  withStorageDisabled,
  withStorageMock,
} from "#test-utils/mocks.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import {
  expectRecordDelete,
  expectRefused,
  listedNames,
  testMissingUpdate,
} from "#test-utils/record-commands.ts";
import { describeRecord } from "#test-utils/record-labels.ts";
import { beforeNextTransaction } from "#test-utils/record-queries.ts";
import { makeTestPng } from "#test-utils/test-image.ts";

/** Whether the local storage folder still holds one stored file. */
const storedFileExists = (filename: string): Promise<boolean> =>
  pathExists(`${getTestStoragePath()}/${filename}`);

/** Upload a small PNG and answer the two stored file names. */
const uploadTestPng = async () => {
  const uploaded = await uploadImageFiles({
    bytes: await makeTestPng(4, 4),
    contentType: "image/png",
  });
  if (!uploaded.ok) throw new Error(uploaded.error);
  return uploaded.value;
};

const imageInput = {
  altText: "A cat",
  filename: nonEmptyString("cat.webp"),
  filenameThumb: nonEmptyString("cat-thumb.webp"),
  name: "Cat",
};

const LONG = "x".repeat(251);
const LIMIT = "x".repeat(250);

/** One metadata case: what it checks, the name and alt text, and the
 *  refusal, or the stored name and alt text. */
const METADATA_CASES: readonly [
  string,
  string,
  string,
  string | { altText: string; name: string },
][] = [
  [
    "trims the name and alt text it stores",
    "  Cat photo  ",
    "  A cat  ",
    { altText: "A cat", name: "Cat photo" },
  ],
  [
    "refuses a name with nothing in it",
    "   ",
    "A cat",
    "Image name is required",
  ],
  ["refuses an empty name", "", "", "Image name is required"],
  [
    "refuses a name past the text box limit",
    LONG,
    "",
    "Image name must be 250 characters or fewer",
  ],
  [
    "refuses alt text past the text box limit",
    "Cat",
    LONG,
    "Alt text must be 250 characters or fewer",
  ],
  [
    "accepts a name and alt text at the limit",
    LIMIT,
    LIMIT,
    { altText: LIMIT, name: LIMIT },
  ],
  ["accepts empty alt text", " Cat ", "", { altText: "", name: "Cat" }],
];

describe("the image metadata rule", () => {
  for (const [title, name, altText, answer] of METADATA_CASES) {
    it(title, () => {
      const expected =
        typeof answer === "string"
          ? { error: answer, ok: false }
          : { ok: true, value: answer };

      expect(imageMetadata(name, altText)).toEqual(expected);
    });
  }
});

describe("the image record's rule", () => {
  it("trims the name and alt text it stores", () => {
    expect(
      imageRecord.rule(
        { ...imageInput, altText: "  A cat  ", name: "  Cat photo  " },
        null,
      ),
    ).toEqual({
      ok: true,
      value: { ...imageInput, altText: "A cat", name: "Cat photo" },
    });
  });

  it("reads absent alt text as empty", () => {
    const { altText: _altText, ...noAlt } = imageInput;

    expect(imageRecord.rule(noAlt, null)).toEqual({
      ok: true,
      value: { ...noAlt, altText: "", name: "Cat" },
    });
  });

  it("refuses a name with nothing in it", () => {
    expect(imageRecord.rule({ ...imageInput, name: "   " }, null)).toEqual({
      error: "Image name is required",
      ok: false,
    });
  });
});

describeWithEnv(
  "the image upload boundary",
  { db: true, storage: "local" },
  () => {
    it("refuses an upload while file storage is off", async () => {
      const bytes = await makeTestPng(2, 2);

      expect(
        await withStorageDisabled(() =>
          uploadImageFiles({ bytes, contentType: "image/png" }),
        ),
      ).toEqual({ error: "File storage is not configured.", ok: false });
    });

    it("refuses a file that is not an image", async () => {
      expect(
        await uploadImageFiles({
          bytes: new TextEncoder().encode("not an image"),
          contentType: "image/png",
        }),
      ).toEqual({
        error: "File does not appear to be a valid image",
        ok: false,
      });
    });

    it("stores the full image and its thumbnail under two names", async () => {
      const { filename, filenameThumb } = await uploadTestPng();

      expect([
        filename.endsWith(".webp"),
        filenameThumb.endsWith(".webp"),
        filename === filenameThumb,
        await storedFileExists(filename),
        await storedFileExists(filenameThumb),
      ]).toEqual([true, true, false, true, true]);
    });

    it("removes both stored files when the image insert fails", async () => {
      const { filename, filenameThumb } = await uploadTestPng();
      const restore = beforeNextTransaction(() =>
        Promise.reject(new Error("insert down")),
      );
      try {
        await expect(
          imageRecord.create({
            altText: "",
            filename,
            filenameThumb,
            name: "Lost",
          }),
        ).rejects.toThrow("insert down");
      } finally {
        restore();
      }
      expect([
        await storedFileExists(filename),
        await storedFileExists(filenameThumb),
      ]).toEqual([false, false]);
    });

    it("uploads files, inserts the row, and logs the upload in one step", async () => {
      const result = await uploadAndCreateImage(
        { altText: "A sunset", name: "Sunset" },
        { bytes: await makeTestPng(4, 4), contentType: "image/png" },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      expect(await storedFileExists(result.value.filename)).toBe(true);
      expect(await loggedMessages()).toEqual(["Image 'Sunset' uploaded"]);
    });
  },
);

describeWithEnv(
  "the image storage failures",
  { db: true, storage: "cdn" },
  () => {
    const errors = setupErrorSpy();

    it("answers a failed upload with its cause and logs it", async () => {
      const bytes = await makeTestPng(4, 4);

      await withExpectedError(() =>
        withCdnRejecting(new Error("upload down"), async () => {
          expect(
            await uploadImageFiles({ bytes, contentType: "image/png" }),
          ).toEqual({
            error: "Image upload failed: Error: upload down",
            ok: false,
          });
        }),
      );
      expect(
        errors.contains('detail="Image upload failed: Error: upload down"'),
      ).toBe(true);
    });

    it("logs each file it cannot remove after a failed insert", async () => {
      const restore = beforeNextTransaction(() =>
        Promise.reject(new Error("insert down")),
      );
      try {
        await withExpectedError(() =>
          withCdnRejecting(new Error("delete down"), async () => {
            await expect(imageRecord.create(imageInput)).rejects.toThrow(
              "insert down",
            );
          }),
        );
      } finally {
        restore();
      }
      expect([
        errors.contains('detail="failed image record cleanup"'),
        errors.contains('detail="failed image thumbnail record cleanup"'),
      ]).toEqual([true, true]);
    });
  },
);

describeRecord(imageRecord, "Image", "Type the image name to confirm", () => {
  it("creates an image from uploaded files and logs the upload", async () => {
    expect(
      await imageRecord.create({ ...imageInput, name: "  Cat  " }),
    ).toMatchObject({
      kind: "written",
      row: { altText: "A cat", filename: "cat.webp", id: 1, name: "Cat" },
    });
    expect(await loggedMessages()).toEqual(["Image 'Cat' uploaded"]);
  });

  it("refuses to create an image whose name is empty", async () => {
    await expectRefused(
      imageRecord.create({ ...imageInput, name: "" }),
      "Image name is required",
    );
    expect(await imageRecord.getAll()).toEqual([]);
  });

  it("lists the images by name", async () => {
    await makeImage("Zebra");
    await makeImage("Ant");

    expect(await listedNames(imageRecord)).toEqual(["Ant", "Zebra"]);
  });

  it("updates the name and alt text and logs it", async () => {
    const image = await makeImage("Before");

    expect(
      await withOwnerRole(() =>
        imageRecord.update(image.id, {
          ...imageInput,
          altText: "New alt",
          name: "After",
        }),
      ),
    ).toMatchObject({
      kind: "written",
      row: { altText: "New alt", id: image.id, name: "After" },
    });
    expect(await loggedMessages()).toEqual(["Image 'After' updated"]);
  });

  it("refuses update and delete outside an active admin surface", async () => {
    const image = await makeImage("Guarded");

    await expect(
      imageRecord.update(image.id, { ...imageInput, name: "Changed" }),
    ).rejects.toThrow("Admin surface context is not active");
    await expect(imageRecord.remove(image.id)).rejects.toThrow(
      "Admin surface context is not active",
    );
  });

  it("keeps the stored links when an update carries no link list", async () => {
    const { image, listingId } = await imageOnListing("Linked");

    await withOwnerRole(() =>
      imageRecord.update(image.id, {
        ...imageInput,
        items: null,
        name: "Linked",
      }),
    );

    expect(
      (await getImagesForItem("listing", listingId)).map((row) => row.id),
    ).toEqual([image.id]);
  });

  it("replaces the stored links with the list an update carries", async () => {
    const { group, image, listing } = await imageOnListingAndGroup(
      "Moved",
      "Summer",
      "Club",
    );

    await withOwnerRole(() =>
      imageRecord.update(image.id, {
        ...imageInput,
        items: [{ id: group.id, kind: "group" }],
        name: "Moved",
      }),
    );

    expect([
      (await getImagesForItem("listing", listing.id)).map((row) => row.id),
      (await getImagesForItem("group", group.id)).map((row) => row.id),
    ]).toEqual([[], [image.id]]);
  });

  it("refuses links to missing records and keeps the image as it was", async () => {
    const image = await makeImage("Kept");
    const listing = await createTestListing({ name: "Real" });

    await expectRefused(
      withOwnerRole(() =>
        imageRecord.update(image.id, {
          ...imageInput,
          items: [
            { id: listing.id, kind: "listing" },
            { id: 98, kind: "listing" },
            { id: 99, kind: "group" },
          ],
          name: "Changed",
        }),
      ),
      "items must name existing records: listing:98, group:99",
    );
    expect((await records.images.find(image.id))?.name).toBe("Kept");
    expect(await loggedMessages()).toEqual(["Listing 'Real' created"]);
  });

  it("skips a link to a missing record when the write asks, and keeps the others", async () => {
    const image = await makeImage("Kept");
    const listing = await createTestListing({ name: "Real" });

    await withOwnerRole(() =>
      imageRecord.update(image.id, {
        ...imageInput,
        items: [
          { id: listing.id, kind: "listing" },
          { id: 98, kind: "listing" },
        ],
        name: "Changed",
        skipMissingItems: true,
      }),
    );

    expect([
      (await records.images.find(image.id))?.name,
      (await getImagesForItem("listing", listing.id)).map((row) => row.id),
    ]).toEqual(["Changed", [image.id]]);
  });

  it("refuses an update whose name is empty", async () => {
    const image = await makeImage("Named");

    await expectRefused(
      withOwnerRole(() =>
        imageRecord.update(image.id, { ...imageInput, name: " " }),
      ),
      "Image name is required",
    );
  });

  testMissingUpdate(imageRecord, imageInput);

  it("answers not-found when the image is deleted before the write", async () => {
    const image = await makeImage("Vanishing");
    const restore = beforeNextTransaction(async () => {
      await runWrite(sql`DELETE FROM images WHERE id = ${image.id}`);
    });
    try {
      expect(
        await withOwnerRole(() =>
          imageRecord.update(image.id, {
            filename: image.filename,
            filenameThumb: image.filenameThumb,
            name: "Gone",
          }),
        ),
      ).toEqual({ kind: "not-found" });
    } finally {
      restore();
    }
    expect(await loggedMessages()).toEqual([]);
  });

  it("refuses deleting an image while file storage is off", async () => {
    const image = await makeImage("Protected");

    expect(
      await withOwnerRole(() =>
        withStorageDisabled(() => imageRecord.remove(image.id)),
      ),
    ).toEqual({
      kind: "refused",
      message: "File storage is not configured.",
      status: 400,
    });
    expect(await records.images.find(image.id)).not.toBeNull();
  });

  it("deletes an image and its stored files, and logs it with the image name", async () => {
    const image = await makeImage("Old");

    await withOwnerRole(() =>
      withStorageMock(async () => {
        await expectRecordDelete(imageRecord, image.id, [
          "Image 'Old' deleted",
        ]);
      }),
    );
    expect(await records.images.find(image.id)).toBe(null);
  });
});
