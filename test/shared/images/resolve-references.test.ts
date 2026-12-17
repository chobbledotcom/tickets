import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  absoluteImageUrls,
  resolveImageReferences,
} from "#shared/images/resolve-references.ts";

describe("absoluteImageUrls", () => {
  it("prefixes every root-relative image path with the site origin", () => {
    const relative = new Map([
      [1, "/image/a.webp"],
      [2, "/image/b.jpg"],
    ]);
    expect(absoluteImageUrls(relative, "tickets.example")).toEqual(
      new Map([
        [1, "https://tickets.example/image/a.webp"],
        [2, "https://tickets.example/image/b.jpg"],
      ]),
    );
  });

  it("returns an empty map for an empty input", () => {
    expect(absoluteImageUrls(new Map(), "tickets.example")).toEqual(new Map());
  });
});

describe("resolveImageReferences", () => {
  const urls = new Map([[5, "https://tickets.example/image/poster.webp"]]);

  it("replaces every reference the table holds with its address on the site", () => {
    expect(
      resolveImageReferences(
        "See ![Poster](img#5) and ![Poster](img#5).",
        urls,
      ),
    ).toBe(
      "See ![Poster](https://tickets.example/image/poster.webp) and ![Poster](https://tickets.example/image/poster.webp).",
    );
  });

  it("resolves a reference whose alt text escapes its brackets", () => {
    expect(resolveImageReferences("![Poster \\[blue\\]](img#5)", urls)).toBe(
      "![Poster \\[blue\\]](https://tickets.example/image/poster.webp)",
    );
  });

  it("resolves a titled reference and keeps its title", () => {
    expect(
      resolveImageReferences(
        'Poster: ![Poster](img#5 "our (best) poster")',
        urls,
      ),
    ).toBe(
      'Poster: ![Poster](https://tickets.example/image/poster.webp "our (best) poster")',
    );
  });

  it("resolves a reference-style picture and its definition", () => {
    expect(
      resolveImageReferences("![Poster][poster]\n\n[poster]: img#5", urls),
    ).toBe(
      "![Poster](https://tickets.example/image/poster.webp)\n\n[poster]: https://tickets.example/image/poster.webp",
    );
  });

  it("keeps a repeated definition line when it resolves the first one", () => {
    expect(
      resolveImageReferences("[5]: img#5\n\n[5]: img#7\n\n![A][5]", urls),
    ).toBe(
      "[5]: https://tickets.example/image/poster.webp\n\n[5]: img#7\n\n![A](https://tickets.example/image/poster.webp)",
    );
  });

  it("keeps the written form of a reference-style picture the table lacks", () => {
    expect(
      resolveImageReferences("![Poster][poster]\n\n[poster]: img#7", urls),
    ).toBe("![Poster][poster]\n\n[poster]: img#7");
  });

  it("keeps the written form of a reference the table lacks", () => {
    expect(resolveImageReferences("See ![Poster](img#7).", urls)).toBe(
      "See ![Poster](img#7).",
    );
  });

  it("keeps a web address that merely names an image", () => {
    expect(
      resolveImageReferences(
        "Directions: [the hall's page](https://example.org/img#5). See ![Poster](img#5).",
        urls,
      ),
    ).toBe(
      "Directions: [the hall's page](https://example.org/img#5). See ![Poster](https://tickets.example/image/poster.webp).",
    );
  });

  it("keeps the written form of a picture whose address is a web address", () => {
    expect(
      resolveImageReferences(
        "Poster: ![hall](https://files.example/hall.webp). See ![Poster](img#5).",
        urls,
      ),
    ).toBe(
      "Poster: ![hall](https://files.example/hall.webp). See ![Poster](https://tickets.example/image/poster.webp).",
    );
  });

  it("keeps prose that merely names an image", () => {
    expect(
      resolveImageReferences("Poster is picture img#5 on the wall.", urls),
    ).toBe("Poster is picture img#5 on the wall.");
  });

  it("keeps the written form when an escaped bracket closes the alt text", () => {
    expect(resolveImageReferences("![a\\](img#5)", urls)).toBe("![a\\](img#5)");
  });

  it("leaves a long run of backslashes after ![ alone", () => {
    const body = `![${"\\".repeat(10_000)}`;
    expect(resolveImageReferences(body, urls)).toBe(body);
  });

  it("keeps a reference inside a code span written as code", () => {
    expect(resolveImageReferences("`![Poster](img#5)`", urls)).toBe(
      "`![Poster](img#5)`",
    );
  });

  it("keeps a reference inside a fenced code block written as code", () => {
    const body = "```\n![Poster](img#5)\n```";
    expect(resolveImageReferences(body, urls)).toBe(body);
  });

  it("keeps code as code and resolves the picture beside it", () => {
    expect(
      resolveImageReferences(
        "Write `![Poster](img#5)` by hand: ![Poster](img#5).",
        urls,
      ),
    ).toBe(
      "Write `![Poster](img#5)` by hand: ![Poster](https://tickets.example/image/poster.webp).",
    );
  });
});
