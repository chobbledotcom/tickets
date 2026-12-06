import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  etsyCollection,
  etsyReviewId,
  etsyReviewUrl,
  etsyShopName,
} from "#scripts/importers/reviews/urls.ts";

describe("Etsy review addresses", () => {
  test("reads a shop handle and a collection address", () => {
    expect(etsyShopName("SomeShop")).toBe("someshop");
    expect(etsyShopName("https://www.etsy.com/shop/SomeShop")).toBe("someshop");
    expect(etsyShopName("https://Someshop.etsy.com/reviews")).toBe("someshop");
    expect(etsyCollection("SomeShop")).toBe(
      "https://www.etsy.com/shop/someshop/reviews",
    );
    expect(etsyCollection("not a shop")).toBeNull();
  });

  test("refuses a host or path that is not an Etsy shop", () => {
    expect(etsyShopName("https://example.com/shop/SomeShop")).toBeNull();
    expect(etsyShopName("https://etsy.com/not-a-shop")).toBeNull();
    expect(etsyShopName("https://shop.etsy.com/not-reviews")).toBeNull();
    expect(etsyShopName("ftp://www.etsy.com/shop/SomeShop")).toBeNull();
    expect(
      etsyShopName("https://seller@www.etsy.com/shop/SomeShop"),
    ).toBeNull();
    expect(etsyShopName("https://www.etsy.com:8443/shop/SomeShop")).toBeNull();
    expect(etsyShopName("https://foo.bar.etsy.com/reviews")).toBeNull();
  });

  test("reads only a review id from a review address", () => {
    expect(
      etsyReviewId("https://www.etsy.com/shop/SomeShop/reviews#review-12"),
    ).toBe("12");
    expect(
      etsyReviewId("https://example.com/shop/SomeShop/reviews#review-12"),
    ).toBeNull();
    expect(
      etsyReviewId("https://www.etsy.com/shop/SomeShop/listing#review-12"),
    ).toBeNull();
    expect(
      etsyReviewId("https://www.etsy.com/shop/SomeShop/reviews#comment-12"),
    ).toBeNull();
    expect(
      etsyReviewId("https://www.etsy.com/shop/SomeShop/reviews#review-0"),
    ).toBeNull();
  });

  test("builds the public address of one review", () => {
    expect(etsyReviewUrl("SomeShop", "12")).toBe(
      "https://www.etsy.com/shop/SomeShop/reviews#review-12",
    );
  });
});
