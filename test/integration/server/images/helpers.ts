import { insertImageRecord, setImagesForItem } from "#db/images.ts";
import { nonEmptyString } from "#shared/validation/string.ts";

/** Insert an image row and link it to a listing, as if it were already
 * uploaded and stored. Shared by tests that check a listing's *other*
 * stored images survive an unrelated upload or deletion. */
export const linkStoredImage = async (
  listingId: number,
  filename: string,
  filenameThumb = `${filename}-thumb.webp`,
) => {
  const image = await insertImageRecord({
    filename: nonEmptyString(filename, "test image filename"),
    filenameThumb: nonEmptyString(
      filenameThumb,
      "test image thumbnail filename",
    ),
    name: filename,
  });
  await setImagesForItem({
    imageIds: [image.id],
    itemId: listingId,
    itemType: "listing",
  });
  return image;
};
