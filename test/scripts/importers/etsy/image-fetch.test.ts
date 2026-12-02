import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  fetchEtsyImage,
  imageName,
  isEtsyImageUrl,
} from "#scripts/importers/etsy/images.ts";

const request = (response: Response) =>
  (() => Promise.resolve(response)) as typeof fetch;

const refusal = async (url: string, response: Response): Promise<string> => {
  try {
    await fetchEtsyImage(url, request(response));
    return "";
  } catch (error) {
    return String(error);
  }
};

describe("Etsy images", () => {
  test("names an image by listing and position", () => {
    expect(imageName("123", 2)).toBe("etsy-123-2");
  });

  test("accepts only HTTPS Etsy image hosts", () => {
    expect(
      [
        "https://i.etsystatic.com/1.jpg",
        "https://www.etsy.com/1.jpg",
        "http://i.etsystatic.com/1.jpg",
        "https://example.com/1.jpg",
        "not a URL",
      ].map(isEtsyImageUrl),
    ).toEqual([true, true, false, false, false]);
  });

  test("returns image bytes as base64", async () => {
    const image = await fetchEtsyImage(
      "https://i.etsystatic.com/1.jpg",
      request(
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/jpeg" },
        }),
      ),
    );
    expect(image).toEqual({ base64: "AQID", contentType: "image/jpeg" });
  });

  test("refuses a non-Etsy address, a failed answer, and non-image text", async () => {
    expect(
      await refusal("https://example.com/1.jpg", new Response()),
    ).toContain("not an HTTPS Etsy image");
    expect(
      await refusal(
        "https://i.etsystatic.com/1.jpg",
        new Response("missing", { status: 404 }),
      ),
    ).toContain("HTTP 404");
    expect(
      await refusal(
        "https://i.etsystatic.com/1.jpg",
        new Response("html", { headers: { "content-type": "text/html" } }),
      ),
    ).toContain("did not answer an image");
    expect(
      await refusal(
        "https://i.etsystatic.com/1.jpg",
        new Response(new Uint8Array([1, 2, 3])),
      ),
    ).toContain("did not answer an image");
  });
});
