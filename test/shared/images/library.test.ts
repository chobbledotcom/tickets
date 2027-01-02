/** The image library's order, and the Site content rule both surfaces share. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { appendImageToItem } from "#db/images.ts";
import {
  byNameThenUpload,
  imageAccessBlock,
  itemLinkKindRefusal,
  itemLinkTargetsRefusal,
} from "#shared/images/library.ts";
import { ItemLinkTypeSchema } from "#shared/item-links/target.ts";
import { nonEmptyString } from "#shared/validation/string.ts";
import { imageOnListingAndGroup, makeImage } from "#test-utils/admin-images.ts";
import { withAdminRole } from "#test-utils/admin-page-test.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { featuresOn } from "#test-utils/settings.ts";
import type { Image } from "#types";

const libraryImage = (id: number, name: string): Image => ({
  altText: "",
  deletePending: false,
  filename: nonEmptyString(`${id}.webp`, "test image filename"),
  filenameThumb: nonEmptyString(`${id}-thumb.webp`, "test thumb filename"),
  id,
  name,
});

describe("image library order", () => {
  it("sorts by name, then the older upload first", () => {
    const images = [
      libraryImage(4, "Banner"),
      libraryImage(2, "Banner"),
      libraryImage(3, "Avatar"),
    ];
    expect(images.toSorted(byNameThenUpload).map((image) => image.id)).toEqual([
      3, 2, 4,
    ]);
    expect(
      byNameThenUpload(libraryImage(2, "Banner"), libraryImage(5, "Banner")),
    ).toBe(-3);
    expect(
      byNameThenUpload(libraryImage(9, "Avatar"), libraryImage(1, "Banner")),
    ).toBe(-1);
  });

  it("only news posts and pages are Site content, and only stock records are warehouse", () => {
    const features = featuresOn();
    expect(
      withAdminRole("owner", () =>
        ItemLinkTypeSchema.options.map((kind) =>
          itemLinkKindRefusal(features, kind),
        ),
      ),
    ).toEqual([null, null, "site", "site", "warehouse", "warehouse"]);
  });
});

describeWithEnv("image library access blocks", { db: true }, () => {
  it("keeps the first role denial when two roles block different targets", () => {
    const page = { id: 1, kind: "page" } as const;
    const stock = { id: 2, kind: "stock_item" } as const;
    expect(
      withAdminRole("agent", () => itemLinkTargetsRefusal([page, stock])),
    ).toBe("images.news_target_gated");
    expect(
      withAdminRole("agent", () => itemLinkTargetsRefusal([stock, page])),
    ).toBe("images.warehouse_target_gated");
  });

  it("an image on a news post or a page blocks a manager only", async () => {
    const onNews = await makeImage("on-news");
    const onPage = await makeImage("on-page");
    const post = await createTestNewsPost("Opening night");
    const page = await createTestSitePage("about");
    await appendImageToItem(onNews.id, { id: post.id, kind: "news" });
    await appendImageToItem(onPage.id, { id: page.id, kind: "page" });

    expect(
      await withAdminRole("manager", () => imageAccessBlock(onNews.id)),
    ).toBe("site_content");
    expect(
      await withAdminRole("manager", () => imageAccessBlock(onPage.id)),
    ).toBe("site_content");
    expect(
      await withAdminRole("editor", () => imageAccessBlock(onNews.id)),
    ).toBeNull();
    expect(
      await withAdminRole("owner", () => imageAccessBlock(onPage.id)),
    ).toBeNull();
  });

  it("an image only on listings and groups blocks nobody", async () => {
    const { image: onListing } = await imageOnListingAndGroup(
      "on-listing",
      "Linked listing",
      "Linked group",
    );

    expect(
      await withAdminRole("manager", () => imageAccessBlock(onListing.id)),
    ).toBeNull();
    expect(
      await withAdminRole("editor", () => imageAccessBlock(onListing.id)),
    ).toBeNull();
  });
});
