import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { rewriteImageDestinations } from "#shared/markdown/index.ts";

describe("rewriteImageDestinations", () => {
  const toPoster = (href: string): string | undefined =>
    href === "img#5" ? "/image/poster.webp" : undefined;

  it("rewrites the picture's address and keeps the rest of the source", () => {
    expect(rewriteImageDestinations("See ![A](img#5) now.", toPoster)).toBe(
      "See ![A](/image/poster.webp) now.",
    );
  });

  it("keeps the written form of an address the rewrite leaves alone", () => {
    expect(rewriteImageDestinations("See ![A](img#9) now.", toPoster)).toBe(
      "See ![A](img#9) now.",
    );
  });

  it("resolves a picture inside a link's text", () => {
    expect(rewriteImageDestinations("[![A](img#5)](https://x)", toPoster)).toBe(
      "[![A](/image/poster.webp)](https://x)",
    );
  });

  it("keeps a `![alt][label]` picture reference as written", () => {
    expect(rewriteImageDestinations("See ![A][5] now.", toPoster)).toBe(
      "See ![A][5] now.",
    );
  });

  it("keeps a picture's title when it rewrites the address", () => {
    expect(
      rewriteImageDestinations('See ![A](img#5 "the poster") now.', toPoster),
    ).toBe('See ![A](/image/poster.webp "the poster") now.');
  });

  it("keeps a title that holds a closing parenthesis", () => {
    expect(
      rewriteImageDestinations(
        'See ![A](img#5 "the (best) poster") now.',
        toPoster,
      ),
    ).toBe('See ![A](/image/poster.webp "the (best) poster") now.');
  });

  it("reads an address written in angle brackets", () => {
    expect(rewriteImageDestinations("See ![A](<img#5>) now.", toPoster)).toBe(
      "See ![A](/image/poster.webp) now.",
    );
  });

  it("resolves a defined reference-style picture and its definition", () => {
    expect(rewriteImageDestinations("![A][5]\n\n[5]: img#5", toPoster)).toBe(
      "![A](/image/poster.webp)\n\n[5]: /image/poster.webp",
    );
  });

  it("keeps a repeated definition line the table does not resolve", () => {
    expect(
      rewriteImageDestinations("[5]: img#9\n\n[5]: img#7\n\n![A][5]", toPoster),
    ).toBe("[5]: img#9\n\n[5]: img#7\n\n![A][5]");
  });

  it("resolves a reference-style picture the prose surrounds", () => {
    expect(
      rewriteImageDestinations("See ![A][5] now.\n\n[5]: img#5", toPoster),
    ).toBe("See ![A](/image/poster.webp) now.\n\n[5]: /image/poster.webp");
  });

  it("resolves a collapsed reference-style picture", () => {
    expect(rewriteImageDestinations("![A][]\n\n[A]: img#5", toPoster)).toBe(
      "![A](/image/poster.webp)\n\n[A]: /image/poster.webp",
    );
  });

  it("resolves a bare reference-style picture", () => {
    expect(rewriteImageDestinations("![A]\n\n[A]: img#5", toPoster)).toBe(
      "![A](/image/poster.webp)\n\n[A]: /image/poster.webp",
    );
  });

  it("resolves a reference-style picture whose alt escapes its brackets", () => {
    expect(rewriteImageDestinations("![A\\]][5]\n\n[5]: img#5", toPoster)).toBe(
      "![A\\]](/image/poster.webp)\n\n[5]: /image/poster.webp",
    );
  });

  it("keeps a definition's title when it resolves the address", () => {
    expect(
      rewriteImageDestinations('![A][5]\n\n[5]: img#5 "the poster"', toPoster),
    ).toBe('![A](/image/poster.webp)\n\n[5]: /image/poster.webp "the poster"');
  });

  it("reads a definition's address written in angle brackets", () => {
    expect(rewriteImageDestinations("![A][5]\n\n[5]: <img#5>", toPoster)).toBe(
      "![A](/image/poster.webp)\n\n[5]: /image/poster.webp",
    );
  });

  it("keeps a definition whose address the rewrite leaves alone", () => {
    expect(rewriteImageDestinations("![A][9]\n\n[9]: img#9", toPoster)).toBe(
      "![A][9]\n\n[9]: img#9",
    );
  });

  it("keeps a definition whose address is a web address", () => {
    expect(
      rewriteImageDestinations(
        "![A][hall]\n\n[hall]: https://files.example/hall.webp",
        toPoster,
      ),
    ).toBe("![A][hall]\n\n[hall]: https://files.example/hall.webp");
  });

  it("resolves a reference-style picture inside a link's text", () => {
    expect(
      rewriteImageDestinations("[![A][5]](https://x)\n\n[5]: img#5", toPoster),
    ).toBe("[![A](/image/poster.webp)](https://x)\n\n[5]: /image/poster.webp");
  });

  it("resolves a picture inside a multi-line blockquote", () => {
    expect(rewriteImageDestinations("> ![A](img#5)\n>\n> text", toPoster)).toBe(
      "> ![A](/image/poster.webp)\n>\n> text",
    );
  });

  it("resolves a reference-style picture inside a multi-line blockquote", () => {
    expect(
      rewriteImageDestinations("> ![A][5]\n>\n> [5]: img#5", toPoster),
    ).toBe("> ![A](/image/poster.webp)\n>\n> [5]: /image/poster.webp");
  });

  it("resolves a picture whose alt text ends in an escaped bracket", () => {
    expect(rewriteImageDestinations("![a\\](b](img#5)", toPoster)).toBe(
      "![a\\](b](/image/poster.webp)",
    );
  });
});
