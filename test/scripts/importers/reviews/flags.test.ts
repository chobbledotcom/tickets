import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { parseReviewOptions } from "#scripts/importers/reviews/flags.ts";

const google = ["google", "--place-id", "ChIJ_places-1"];

describe("review importer flags", () => {
  test("reads a Google place ID, review cap, preview, and secret file", () => {
    const tokenFile = ".scratch/apify-token";
    const args = [
      ...google,
      "--max-reviews=25",
      `--token-file=${tokenFile}`,
      "--plan",
    ];
    expect(parseReviewOptions(args)).toEqual({
      collectionUrl:
        "https://www.google.com/maps/place/?q=place_id:ChIJ_places-1",
      maxReviews: 25,
      plan: true,
      provider: "google",
      tokenFile,
    });
  });

  test("cleans a page's review collection address and defaults the cap", () => {
    expect(
      parseReviewOptions([
        "facebook",
        "--page",
        "https://m.facebook.com/Example/reviews/?fbclid=ignore#fragment",
      ]),
    ).toEqual({
      collectionUrl: "https://www.facebook.com/Example/reviews/",
      maxReviews: 100,
      plan: false,
      provider: "facebook",
      tokenFile: null,
    });
    expect(
      parseReviewOptions([
        "facebook",
        "--page",
        "https://www.facebook.com/profile.php?id=123&fbclid=ignore",
      ]).collectionUrl,
    ).toBe("https://www.facebook.com/profile.php?id=123&sk=reviews");
  });

  test("cleans an Etsy shop address and defaults to 500 reviews", () => {
    for (const shop of [
      "SomeShop",
      "https://www.etsy.com/shop/SomeShop",
      "https://www.etsy.com/uk/shop/SomeShop/reviews?ref=shop",
      "https://someshop.etsy.com/reviews",
    ]) {
      expect(parseReviewOptions(["etsy", "--shop", shop])).toEqual({
        collectionUrl: "https://www.etsy.com/shop/someshop/reviews",
        maxReviews: 500,
        plan: false,
        provider: "etsy",
        tokenFile: null,
      });
    }
  });

  test("refuses missing, foreign, and malformed options", () => {
    const refusals = [
      [[], "Choose etsy, facebook, or google."],
      [["google"], "--place-id needs a Google Maps place ID."],
      [["facebook"], "--page needs an HTTPS Facebook page URL."],
      [["etsy"], "--shop needs an Etsy shop name or URL."],
      [["google", "--place-id"], "--place-id needs a Google Maps place ID."],
      [[...google, "--page", "wrong"], "Unknown argument: --page"],
      [[...google, "--", "extra"], "Unknown argument: extra"],
      [[...google, "--token-file"], "--token-file needs a value."],
    ] as const;
    for (const [args, message] of refusals) {
      expect(() => parseReviewOptions(args)).toThrow(message);
    }
    for (const page of [
      "http://facebook.com/Example",
      "https://facebook.com.evil.example/Example",
      "https://facebook.com/example/posts/123",
      "https://facebook.com/profile.php",
    ]) {
      expect(() => parseReviewOptions(["facebook", "--page", page])).toThrow(
        "--page needs an HTTPS Facebook page URL.",
      );
    }
    for (const shop of [
      "Not a shop address",
      "ftp://www.etsy.com/shop/SomeShop",
      "https://seller@www.etsy.com/shop/SomeShop",
    ]) {
      expect(() => parseReviewOptions(["etsy", "--shop", shop])).toThrow(
        "--shop needs an Etsy shop name or URL.",
      );
    }
  });

  test("allows bounded whole review counts only", () => {
    for (const count of ["", "0", "2.5", "Infinity", "10001"]) {
      expect(() =>
        parseReviewOptions([...google, `--max-reviews=${count}`]),
      ).toThrow("--max-reviews needs a whole number from 1 to 10000.");
    }
    for (const count of ["", "0", "19", "2.5", "10001"]) {
      expect(() =>
        parseReviewOptions([
          "etsy",
          "--shop",
          "SomeShop",
          `--max-reviews=${count}`,
        ]),
      ).toThrow("--max-reviews needs a whole number from 20 to 10000.");
    }
  });
});
