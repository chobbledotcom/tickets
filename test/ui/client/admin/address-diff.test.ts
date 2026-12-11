/**
 * The address-differences helpers: word-level diffing of the typed address
 * against the chosen one, and rendering the highlighted notice element.
 */

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  diffAddressWords,
  renderAddressDiff,
} from "#src/ui/client/admin/address-diff.ts";
import { addressDiffHtml } from "#test-utils/address-lookup-dom.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("diffAddressWords", () => {
  it("marks only the chosen words missing from the typed address", () => {
    expect(
      diffAddressWords("10 Downing Street", "10 Downing Street, LONDON"),
    ).toEqual([
      { changed: false, text: "10 Downing Street," },
      { changed: true, text: "LONDON" },
    ]);
  });

  it("ignores case and punctuation when comparing", () => {
    expect(diffAddressWords("10, downing STREET", "10 Downing Street")).toEqual(
      [{ changed: false, text: "10 Downing Street" }],
    );
  });

  it("groups consecutive changed words into one run", () => {
    expect(diffAddressWords("1 Old Lane", "1 New Long Road")).toEqual([
      { changed: false, text: "1" },
      { changed: true, text: "New Long Road" },
    ]);
  });

  it("everything is changed against an empty typed address", () => {
    expect(diffAddressWords("", "1 Road")).toEqual([
      { changed: true, text: "1 Road" },
    ]);
  });
});

describe("renderAddressDiff", () => {
  const { installDom, cleanup } = createDomInstaller(["Event"]);
  afterEach(cleanup);

  const mountNotice = () => {
    installDom(addressDiffHtml);
    return requireElement<HTMLOutputElement>(document, "[data-address-diff]");
  };

  it("shows the heading and marks the differing words", () => {
    const output = mountNotice();
    renderAddressDiff("10 Downing Street", "10 Downing Street, LONDON");
    expect(output.hidden).toBe(false);
    expect(
      Array.from(output.children, (child) => [
        child.localName,
        child.textContent,
      ]),
    ).toEqual([
      ["strong", "Differs: "],
      ["span", "10 Downing Street, "],
      ["mark", "LONDON "],
    ]);
  });

  it("stays hidden when the chosen address matches the typed one", () => {
    const output = mountNotice();
    output.hidden = false;
    renderAddressDiff("10 Downing Street", "10 downing street");
    expect(output.hidden).toBe(true);
  });

  it("stays hidden when nothing was typed before choosing", () => {
    const output = mountNotice();
    output.hidden = false;
    renderAddressDiff("   ", "10 Downing Street");
    expect(output.hidden).toBe(true);
  });

  it("does nothing on pages without the notice element", () => {
    installDom("<p>No notice</p>");
    renderAddressDiff("a", "b");
    expect(document.body.innerHTML).toBe("<p>No notice</p>");
  });

  it("a notice missing its heading copy falls back to blank text", () => {
    const output = mountNotice();
    output.removeAttribute("data-diff-heading");
    renderAddressDiff("1 Old Road", "1 New Road");
    expect(output.hidden).toBe(false);
    expect(requireElement(output, "strong").textContent).toBe(" ");
    expect(requireElement(output, "mark").textContent).toBe("New ");
  });
});
