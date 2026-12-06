import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { scrapeReviews } from "#scripts/importers/reviews/scrape.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import {
  date,
  facebookRow,
  googleRow,
  options,
  scrape,
  token,
} from "#test/scripts/importers/reviews/support.ts";

describe("scraped review normalization", () => {
  test("ignores Google place metadata but reports malformed review rows", async () => {
    using _requests = scrape([
      null,
      123,
      { error: " ", title: "Example venue" },
      {
        reviews: [
          null,
          false,
          googleRow("empty-id", { reviewId: 0 }),
          googleRow("unsafe-id", { reviewId: Number.MAX_SAFE_INTEGER + 1 }),
          googleRow("missing-date", { publishedAtDate: undefined }),
          googleRow("local-date", { publishedAtDate: `${date}T08:00:00` }),
          googleRow("invalid-time", { publishedAtDate: `${date}TabcZ` }),
          googleRow("offset-date", {
            publishedAtDate: `${date}T23:30:00-08:00`,
          }),
        ],
      },
      { text: "Legacy flat review" },
      { reviewText: "Flat review without primary fields" },
    ]);
    const rows = await scrapeReviews(options("google"), { fetch, token });
    expect(
      rows.map((row) => [
        row.row,
        row.externalId,
        "fields" in row ? row.fields.date : row.reason,
      ]),
    ).toEqual([
      [1, null, "No review text."],
      [2, null, "No review text."],
      [3, null, "No reliable review ID."],
      [4, null, "No reliable review ID."],
      [5, "missing-date", "No valid review date or reviewer name."],
      [6, "local-date", "No valid review date or reviewer name."],
      [7, "invalid-time", "No valid review date or reviewer name."],
      [8, "offset-date", date],
      [9, null, "No reliable review ID."],
      [10, null, "No reliable review ID."],
    ]);
  });

  test("removes line indentation and trailing whitespace without enabling Markdown", async () => {
    using _requests = scrape([
      googleRow("literal", {
        text: "First line  \n  \t**Unhappy** ![logo](https://example.net/logo.png)\t \n\tLast line",
      }),
    ]);
    const [review] = await scrapeReviews(options("google"), { fetch, token });
    assert(review && "fields" in review);
    expect(review.fields.text).toBe(
      [
        "First line",
        String.raw`\*\*Unhappy\*\* \!\[logo\]\(https\:\/\/example\.net\/logo\.png\)`,
        "Last line",
      ].join("\n"),
    );
    expect(renderMarkdown(review.fields.text, new Map()).trim()).toBe(
      "<p>First line\n**Unhappy** ![logo](https://example.net/logo.png)\nLast line</p>",
    );
  });

  test("refuses the Etsy provider in the shared scraper", async () => {
    await expect(
      scrapeReviews(options("etsy"), { fetch, token }),
    ).rejects.toThrow("The Etsy reviews use their own scraper.");
  });

  test("uses only valid Facebook story IDs and links them only with a valid page ID", async () => {
    using _requests = scrape([
      facebookRow({
        reviewId: "fallback",
        url: "https://m.facebook.com/story.php?story_fbid=pfbidNoPage",
      }),
      facebookRow({
        url: "https://www.facebook.com/story.php?story_fbid=pfbidBadPage&id=wrong",
      }),
      facebookRow({
        reviewId: "noStoryId",
        url: "https://www.facebook.com/story.php?id=52",
      }),
      facebookRow({
        url: "https://www.facebook.com/story.php?story_fbid=invalid&id=52",
      }),
      facebookRow({
        url: "https://web.facebook.com/story.php?ref=no&id=52&story_fbid=567",
      }),
    ]);
    const rows = await scrapeReviews(options("facebook"), { fetch, token });
    expect(
      rows.map((row) => [
        row.externalId,
        "fields" in row ? row.fields.url : row.reason,
      ]),
    ).toEqual([
      ["pfbidNoPage", null],
      ["pfbidBadPage", null],
      ["noStoryId", null],
      [null, "No reliable review ID."],
      ["567", "https://www.facebook.com/story.php?story_fbid=567&id=52"],
    ]);
  });
});
