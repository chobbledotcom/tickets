/**
 * Address-lookup client enhancement: reveals the server-rendered panel,
 * searches the endpoint, fills the select, and copies the chosen line into the
 * always-editable textarea (re-hiding the dropdown and firing an input event
 * so dependent enhancements refresh).
 */

import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { setupPanel } from "#src/ui/client/admin/address-lookup.ts";
import { forEachMatch } from "#src/ui/client/dom.ts";
import {
  addressFormSpec,
  flushLookup,
  oneIn,
  panelSpec,
} from "#test-utils/address-lookup-dom.ts";
import {
  type ElementSpec,
  type FakeElement,
  installFakeDom,
  restoreDocument,
} from "#test-utils/fake-dom.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";

type Parts = {
  form: FakeElement;
  panel: FakeElement;
  searchInput: FakeElement;
  findButton: FakeElement;
  resultsLabel: FakeElement;
  select: FakeElement;
  status: FakeElement;
  textarea: FakeElement;
};

/** Install the DOM, run the enhancement, and hand back the pieces. */
const setup = (): Parts => {
  const [form] = installFakeDom([addressFormSpec()]);
  forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);
  const one = oneIn(form!);
  return {
    findButton: one("[data-address-find]"),
    form: form!,
    panel: one("[data-address-lookup]"),
    resultsLabel: one("[data-address-results-label]"),
    searchInput: one("[data-address-search]"),
    select: one("[data-address-results]"),
    status: one("[data-address-status]"),
    textarea: one("textarea"),
  };
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

/** Install a form holding this (possibly stripped-down) panel plus the
 *  address textarea, run the enhancement, and hand back the form. */
const initPanelInForm = (panel: ElementSpec): FakeElement => {
  const [form] = installFakeDom([
    { children: [panel, { name: "address", tag: "textarea" }], tag: "form" },
  ]);
  forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);
  return form!;
};

describe("address lookup client", () => {
  afterEach(() => {
    restoreDocument();
  });

  test("a select without its results-label wrapper stays disabled", () => {
    // The select alone isn't enough — revealing it needs the label to unhide.
    const partial = panelSpec();
    partial.children = partial.children!.map((c) =>
      "addressResultsLabel" in (c.data ?? {})
        ? { data: { addressResults: "" }, tag: "select" as const }
        : c,
    );
    const form = initPanelInForm(partial);
    expect(form.querySelector("[data-address-lookup]")!.hidden).toBe(true);
  });

  test("does nothing on a page without a panel", () => {
    const [textarea] = installFakeDom([{ name: "address", tag: "textarea" }]);
    expect(() => {
      forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);
    }).not.toThrow();
    expect(textarea!.readOnly).toBe(false);
  });

  test("leaves the panel hidden when the address textarea is missing", () => {
    const [panel] = installFakeDom([panelSpec()]);
    forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);
    expect(panel!.hidden).toBe(true);
  });

  test("leaves a panel missing its own controls hidden", () => {
    const gutted = { ...panelSpec(), children: [] };
    const form = initPanelInForm(gutted);
    expect(form.querySelector("[data-address-lookup]")!.hidden).toBe(true);
  });

  // Any single absent control disables the whole panel — a partial panel
  // must never be revealed half-wired.
  for (const missing of [
    "addressSearch",
    "addressFind",
    "addressResultsLabel",
    "addressResults",
    "addressStatus",
  ]) {
    test(`leaves a panel missing its ${missing} control hidden`, () => {
      const hasControl = (spec: ElementSpec): boolean =>
        missing in (spec.data ?? {}) || (spec.children ?? []).some(hasControl);
      const partial = panelSpec();
      partial.children = partial.children!.filter((c) => !hasControl(c));
      const form = initPanelInForm(partial);
      expect(form.querySelector("[data-address-lookup]")!.hidden).toBe(true);
    });
  }

  test("reveals the panel and leaves the textarea editable", () => {
    const { panel, textarea } = setup();
    expect(panel.hidden).toBe(false);
    expect(textarea.readOnly).toBe(false);
  });

  test("searching fills the select with a placeholder plus each address", async () => {
    let requested = "";
    let credentials = "";
    using _fetch = stubFetch((url, init) => {
      requested = url;
      credentials = String(init?.credentials);
      return Promise.resolve(
        jsonResponse({ addresses: ["10 Downing Street", "11 Downing Street"] }),
      );
    });
    const { findButton, resultsLabel, searchInput, select, status } = setup();
    searchInput.value = "sw1a 2aa";

    findButton.dispatch("click");
    await flushLookup();

    expect(requested).toBe("/address-lookup?search=sw1a%202aa");
    expect(credentials).toBe("same-origin");
    expect(select.children.map((o) => o.value)).toEqual([
      "",
      "10 Downing Street",
      "11 Downing Street",
    ]);
    expect(select.children[0]!.textContent).toBe("Select an address…");
    expect(select.children[1]!.textContent).toBe("10 Downing Street");
    expect(resultsLabel.hidden).toBe(false);
    expect(status.hidden).toBe(true);
  });

  test("shows the searching message and busy button while the lookup is in flight", async () => {
    const hold = Promise.withResolvers<Response>();
    using _fetch = stubFetch(() => hold.promise);
    const { findButton, searchInput, status } = setup();
    searchInput.value = "SW1A 2AA";

    findButton.dispatch("click");
    await flushLookup();

    expect(status.textContent).toBe("Searching…");
    expect(status.hidden).toBe(false);
    expect(findButton.disabled).toBe(true);
    expect(findButton.getAttribute("aria-busy")).toBe("true");

    hold.resolve(jsonResponse({ addresses: ["10 Downing Street"] }));
    await flushLookup();

    expect(findButton.disabled).toBe(false);
    expect(findButton.getAttribute("aria-busy")).toBeNull();
  });

  test("an error response that still carries addresses is an error", async () => {
    // The status code decides — a failing response never populates the select.
    using _fetch = stubFetch(
      jsonResponse({ addresses: ["10 Downing Street"] }, 500),
    );
    const { findButton, searchInput, select, status } = setup();
    searchInput.value = "SW1A 2AA";

    findButton.dispatch("click");
    await flushLookup();

    expect(status.textContent).toBe("Lookup failed");
    expect(select.children.length).toBe(0);
  });

  test("an empty search box never calls the endpoint", async () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    const { findButton, searchInput } = setup();
    searchInput.value = "   ";

    findButton.dispatch("click");
    await flushLookup();

    expect(fetchStub.calls.length).toBe(0);
  });

  test("Enter in the search box searches instead of submitting the form", async () => {
    using _fetch = stubFetch(jsonResponse({ addresses: ["A"] }));
    const { searchInput, select } = setup();
    searchInput.value = "SW1A 2AA";
    let prevented = false;

    searchInput.dispatch("keydown", {
      key: "Enter",
      preventDefault: () => {
        prevented = true;
      },
    });
    await flushLookup();

    expect(prevented).toBe(true);
    expect(select.children.length).toBe(2);
  });

  test("other keys in the search box are ignored", async () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    const { searchInput } = setup();
    searchInput.value = "SW1A 2AA";

    searchInput.dispatch("keydown", { key: "a", preventDefault: () => {} });
    await flushLookup();

    expect(fetchStub.calls.length).toBe(0);
  });

  test("no matches shows the no-results message and keeps the select hidden", async () => {
    using _fetch = stubFetch(jsonResponse({ addresses: [] }));
    const { findButton, resultsLabel, searchInput, status } = setup();
    searchInput.value = "ZZ99 9ZZ";

    findButton.dispatch("click");
    await flushLookup();

    expect(status.textContent).toBe("No addresses found");
    expect(status.hidden).toBe(false);
    expect(resultsLabel.hidden).toBe(true);
  });

  /** Run a search with the current fetch stub and report what the status shows. */
  const searchStatus = async (): Promise<{
    hidden: boolean;
    text: string;
  }> => {
    const { findButton, searchInput, status } = setup();
    searchInput.value = "SW1A 2AA";

    findButton.dispatch("click");
    await flushLookup();

    return { hidden: status.hidden, text: status.textContent };
  };

  test("a server error shows the server's message", async () => {
    using _fetch = stubFetch(
      jsonResponse({ error: "Not a valid postcode" }, 400),
    );
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Not a valid postcode",
    });
  });

  test("a 200 with no address list falls back to the panel's error copy", async () => {
    using _fetch = stubFetch(jsonResponse({}));
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Lookup failed",
    });
  });

  test("a network failure falls back to the panel's error copy", async () => {
    using _fetch = stubFetch(new Error("offline"));
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Lookup failed",
    });
  });

  test("a panel missing a copy attribute falls back to empty text", async () => {
    // The server always renders every data-* string; if one is missing the
    // status simply stays blank instead of showing "undefined".
    using _fetch = stubFetch(jsonResponse({ addresses: [] }));
    const bare = panelSpec();
    bare.data = { addressLookup: "" };
    const [form] = installFakeDom([
      { children: [bare, { name: "address", tag: "textarea" }], tag: "form" },
    ]);
    forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel);
    const searchInput = form!.querySelector("[data-address-search]")!;
    searchInput.value = "SW1A 2AA";

    form!.querySelector("[data-address-find]")!.dispatch("click");
    await flushLookup();

    const status = form!.querySelector("[data-address-status]")!;
    expect(status.textContent).toBe("");
    expect(status.hidden).toBe(true);
  });

  test("choosing an address replaces whatever the textarea held", () => {
    const { select, textarea } = setup();
    textarea.value = "half-typed address";
    select.value = "10 Downing Street, LONDON";

    select.dispatch("change");

    expect(textarea.value).toBe("10 Downing Street, LONDON");
  });

  test("choosing an address re-hides the dropdown", () => {
    const { resultsLabel, select, textarea } = setup();
    resultsLabel.hidden = false;
    select.value = "10 Downing Street, LONDON";

    select.dispatch("change");

    expect(textarea.value).toBe("10 Downing Street, LONDON");
    expect(resultsLabel.hidden).toBe(true);
  });

  test("choosing an address fires an input event on the textarea", () => {
    const { select, textarea } = setup();
    let inputs = 0;
    textarea.addEventListener("input", () => {
      inputs += 1;
    });
    select.value = "10 Downing Street, LONDON";

    select.dispatch("change");

    expect(inputs).toBe(1);
  });

  test("choosing the placeholder leaves the textarea alone", () => {
    const { select, textarea } = setup();
    textarea.value = "already chosen";
    select.value = "";

    select.dispatch("change");

    expect(textarea.value).toBe("already chosen");
  });
});
