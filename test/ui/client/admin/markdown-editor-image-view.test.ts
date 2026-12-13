/**
 * The rich editor's pictures
 * (`src/ui/client/admin/markdown-editor-image-view.ts`): the image node view
 * that shows the picture a stored address names.
 */

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import type { Window } from "happy-dom";
import { STATIC_ASSET_OUTFILES } from "#scripts/static-assets/outfiles.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { requireElement } from "#test-utils/happy-dom.ts";
import { cleanup, enhanced } from "#test-utils/markdown-editor-dom.ts";
import {
  fetchStubHolder,
  flush,
  renderEditorImage,
  restoreHeldStub,
  twoImageList,
} from "#test-utils/markdown-image-dialog.ts";

afterEach(cleanup);
afterEach(restoreHeldStub);

describe("the editor's pictures", () => {
  it("renders each stored image address through the library", async () => {
    const cases = [
      // A short-form reference shows the library picture...
      { alt: "Alpha", markdown: "![Alpha](img#2)", src: "/image/alpha.webp" },
      // ...with or without alt text...
      { alt: "", markdown: "![](img#2)", src: "/image/alpha.webp" },
      // ...and an id the library lacks shows the alt text alone. No src at
      // all: an empty src would make the browser request the page.
      { alt: "Gone", markdown: "![Gone](img#404)", src: null },
      // An ordinary address renders as written.
      { markdown: "![Direct](/image/direct.webp)", src: "/image/direct.webp" },
    ];
    for (const { markdown, src, alt } of cases) {
      const { image, handle } = await renderEditorImage(markdown);

      expect(image.getAttribute("src")).toBe(src);
      if (alt !== undefined) expect(image.alt).toBe(alt);
      // The markdown schema makes pictures draggable.
      expect(image.draggable).toBe(true);
      handle.view.destroy();
    }
  });

  it("reads the library once for every picture in the editor", async () => {
    const { handle } = await renderEditorImage(
      "![Alpha](img#2)\n\n![Zebra](img#9)",
    );

    expect(fetchStubHolder.stub?.calls.length).toBe(1);
    handle.view.destroy();
  });

  it("shows the alt text when the library cannot load", async () => {
    const { image, handle } = await renderEditorImage(
      "![Alpha](img#2)",
      new Error("storage down"),
    );

    expect(image.alt).toBe("Alpha");
    expect(image.hasAttribute("src")).toBe(false);
    handle.view.destroy();
  });

  it("updates the picture when the reference's alt text changes", async () => {
    const { image, handle } = await renderEditorImage(
      '![Old](img#2 "Kept caption")',
    );

    expect(image.getAttribute("src")).toBe("/image/alpha.webp");
    expect(image.title).toBe("Kept caption");

    // Rename the alt text the way a document change would.
    let imagePos = -1;
    handle.view.state.doc.descendants((node, pos) => {
      if (node.type.name === "image") {
        imagePos = pos;
        return false;
      }
      return true;
    });
    handle.view.dispatch(
      handle.view.state.tr.setNodeAttribute(imagePos, "alt", "New"),
    );
    handle.view.dispatch(
      handle.view.state.tr.setNodeAttribute(imagePos, "title", ""),
    );
    await flush();

    expect(image.alt).toBe("New");
    expect(image.hasAttribute("title")).toBe(false);
    expect(image.getAttribute("src")).toBe("/image/alpha.webp");
    handle.view.destroy();
  });

  it("keeps an inserted picture inside the editor box", async () => {
    // The compiled stylesheet is what the browser downloads. Its width rule
    // must reach the editor's image node through the real cascade.
    const stylesheet = await Deno.readTextFile(STATIC_ASSET_OUTFILES.css);
    fetchStubHolder.stub = stubFetch(twoImageList());
    const { window, handle } = enhanced("![Alpha](img#2)", { stylesheet });
    const image = requireElement<HTMLImageElement>(
      window.document,
      ".ProseMirror img",
    );
    await flush();

    const happyWindow = window as Window & {
      getComputedStyle: (element: unknown) => CSSStyleDeclaration;
    };
    const computed = happyWindow.getComputedStyle(image);
    expect(computed.maxWidth).toBe("100%");
    // A block picture skips the inline line box that can leave a sliver.
    expect(computed.display).toBe("block");
    handle.view.destroy();
  });
});
