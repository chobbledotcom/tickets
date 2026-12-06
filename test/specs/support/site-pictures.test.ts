import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  expectFooterPicture,
  expectProsePicture,
  footerHtml,
  footerShowsPicture,
  proseHtml,
  readShowsFooterPicture,
  readShowsProsePicture,
  sitePictureTag,
  textWithSitePicture,
  wordsWithSitePicture,
} from "#test/specs/support/site-pictures.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { TestBrowser } from "#test-utils/test-browser.ts";

describe("the site picture helpers", () => {
  /** A world holding the one picture a story has put in the site's words. */
  const worldWithPicture = (): TicketsWorld =>
    ({
      siteImage: { alt: "A sunny field", filename: "field.png", id: 3 },
    }) as TicketsWorld;

  it("shows the picture at its own address, with the owner's words", () => {
    expect(sitePictureTag(worldWithPicture())).toBe(
      '<img src="/image/field.png" alt="A sunny field">',
    );
  });

  it("places the picture in the owner's text", () => {
    expect(textWithSitePicture(worldWithPicture())).toBe(
      "Have a look. ![A sunny field](img#3)",
    );
  });

  it("places the story's picture after the owner's words", () => {
    expect(wordsWithSitePicture(worldWithPicture(), "Doors open Friday.")).toBe(
      "Doors open Friday.\n\n![A sunny field](img#3)",
    );
  });

  it("slices out the page's footer region", () => {
    expect(
      footerHtml(
        '<main>words</main><footer class="site-footer"><p>footer words</p></footer>',
      ),
    ).toBe('<footer class="site-footer"><p>footer words</p>');
  });

  it("fails loudly when the page shows no footer", () => {
    expect(() => footerHtml("<main>words</main>")).toThrow(
      "the page renders no site footer",
    );
  });

  it("slices out the page's own words, never the footer's", () => {
    expect(
      proseHtml(
        '<main><div class="prose"><p>page words</p></div></main>' +
          '<footer class="site-footer"><p>footer words</p></footer>',
      ),
    ).toBe('<div class="prose"><p>page words</p></div>');
  });

  it("fails loudly when the page shows no words of its own", () => {
    expect(() =>
      proseHtml('<footer class="site-footer"><p>footer words</p></footer>'),
    ).toThrow("the page renders no words of its own");
  });

  it("fails loudly when the page's own words never close", () => {
    expect(() =>
      proseHtml('<main><div class="prose"><p>page words</p>'),
    ).toThrow("the page renders no words of its own");
  });

  it("fails loudly when the footer never closes", () => {
    expect(() =>
      footerHtml('<main>words</main><footer class="site-footer"><p>footer'),
    ).toThrow("the page renders no site footer");
  });

  it("reads the story's picture inside the page's footer region", () => {
    expect(() =>
      expectFooterPicture(
        worldWithPicture(),
        '<main>words</main><footer class="site-footer">' +
          '<p>Come along.</p><img src="/image/field.png" alt="A sunny field"></footer>',
      ),
    ).not.toThrow();
  });

  it("says so when the footer shows no picture", () => {
    expect(() =>
      expectFooterPicture(
        worldWithPicture(),
        '<footer class="site-footer"><p>Come along.</p></footer>',
      ),
    ).toThrow();
  });

  it("says so when a reference is left unresolved anywhere on the page", () => {
    expect(() =>
      expectFooterPicture(
        worldWithPicture(),
        '<footer class="site-footer"><img src="/image/field.png" alt="A sunny field"></footer>' +
          "<p>Still shows img#3.</p>",
      ),
    ).toThrow();
  });

  it("reads the story's picture in the page's own words", () => {
    expect(() =>
      expectProsePicture(
        worldWithPicture(),
        '<main><div class="prose"><p>Come along.</p>' +
          '<img src="/image/field.png" alt="A sunny field"></div></main>' +
          '<footer class="site-footer"></footer>',
      ),
    ).not.toThrow();
  });

  it("says so when the picture shows only in the footer", () => {
    expect(() =>
      expectProsePicture(
        worldWithPicture(),
        '<main><div class="prose"><p>Come along.</p></div></main>' +
          '<footer class="site-footer">' +
          '<img src="/image/field.png" alt="A sunny field"></footer>',
      ),
    ).toThrow();
  });

  it("says so when a reference is left unresolved in the page's own words", () => {
    expect(() =>
      expectProsePicture(
        worldWithPicture(),
        '<main><div class="prose">' +
          '<img src="/image/field.png" alt="A sunny field">' +
          "Still shows img#3.</div></main>",
      ),
    ).toThrow();
  });

  /** A browser that opened a page the site answered with this status, whose
   * page shows this HTML. */
  const answeredBrowser = (answered: number, html: string): TestBrowser => {
    const browser = new TestBrowser();
    browser.answered = answered;
    browser.currentHtml = html;
    return browser;
  };

  /** The read refuses a page that does not show the story's picture the way
   * the story expects: the same refusal the stories see. */
  const expectReadToThrow = (browser: TestBrowser): void => {
    expect(() =>
      footerShowsPicture(worldWithPicture(), 200, browser),
    ).toThrow();
  };

  it("passes for a page the site answered with the status the story expects", () => {
    expect(() =>
      footerShowsPicture(
        worldWithPicture(),
        200,
        answeredBrowser(
          200,
          '<main>words</main><footer class="site-footer">' +
            '<img src="/image/field.png" alt="A sunny field"></footer>',
        ),
      ),
    ).not.toThrow();
  });

  it("says so when the site answered with another status", () => {
    expectReadToThrow(
      answeredBrowser(
        500,
        '<footer class="site-footer"><img src="/image/field.png" alt="A sunny field"></footer>',
      ),
    );
  });

  it("says so when the answered page's footer shows no picture", () => {
    expectReadToThrow(
      answeredBrowser(
        200,
        '<footer class="site-footer"><p>Come along.</p></footer>',
      ),
    );
  });

  /** The reader refuses a page that does not show the story's picture the way
   * the story expects. */
  const expectReaderToThrow = (
    read: (world: TicketsWorld, browser: TestBrowser, words: string) => void,
    browser: TestBrowser,
    words: string,
  ): void => {
    expect(() => read(worldWithPicture(), browser, words)).toThrow();
  };

  it("reads the story's words and picture in the page's own words", () => {
    expect(() =>
      readShowsProsePicture(
        worldWithPicture(),
        answeredBrowser(
          200,
          '<main><div class="prose"><p>Doors open Friday.</p>' +
            '<img src="/image/field.png" alt="A sunny field"></div></main>',
        ),
        "Doors open Friday.",
      ),
    ).not.toThrow();
  });

  it("says so when the story's read gets another status", () => {
    expectReaderToThrow(
      readShowsFooterPicture,
      answeredBrowser(
        500,
        '<footer class="site-footer">' +
          '<img src="/image/field.png" alt="A sunny field"></footer>',
      ),
      "Doors open Friday.",
    );
  });

  it("says so when the words are not the page's own", () => {
    expectReaderToThrow(
      readShowsProsePicture,
      answeredBrowser(
        200,
        '<main><div class="prose">' +
          '<img src="/image/field.png" alt="A sunny field"></div></main>',
      ),
      "Doors open Friday.",
    );
  });
});
