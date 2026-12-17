/**
 * Address-lookup client enhancement: reveals the server-rendered panel,
 * searches the endpoint, fills the select, and copies the chosen line into the
 * always-editable textarea (re-hiding the dropdown and firing an input event
 * so dependent enhancements refresh).
 */

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  addressFormHtml,
  addressPanelHtml,
  chooseAddressLine,
  enhanceAddressPanels,
  searchForAddress,
  setupAddressForm,
  waitForAddressSearch,
} from "#test-utils/address-lookup-dom.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("address lookup client", () => {
  const { installDom, cleanup } = createDomInstaller([
    "Event",
    "KeyboardEvent",
  ]);
  afterEach(cleanup);
  const setup = () => setupAddressForm(installDom);

  it("does nothing on a page without a panel", () => {
    installDom('<textarea name="address"></textarea>');
    enhanceAddressPanels();
    expect(
      requireElement<HTMLTextAreaElement>(document, "textarea").readOnly,
    ).toBe(false);
  });

  it("leaves the panel hidden when the address textarea is missing", () => {
    installDom(addressPanelHtml);
    enhanceAddressPanels();
    expect(
      requireElement<HTMLElement>(document, "[data-address-lookup]").hidden,
    ).toBe(true);
  });

  it("leaves a panel missing its own controls hidden", () => {
    installDom(addressFormHtml());
    const panel = requireElement<HTMLElement>(
      document,
      "[data-address-lookup]",
    );
    panel.replaceChildren();
    enhanceAddressPanels();
    expect(panel.hidden).toBe(true);
  });

  for (const missing of [
    "search",
    "find",
    "results-label",
    "results",
    "status",
  ]) {
    it(`leaves a panel missing its ${missing} control hidden`, () => {
      installDom(addressFormHtml());
      const panel = requireElement<HTMLElement>(
        document,
        "[data-address-lookup]",
      );
      const control = requireElement(panel, `[data-address-${missing}]`);
      // Keep the select in the panel when only its label is absent.
      if (missing === "results-label") control.before(...control.children);
      document.body.append(control);
      enhanceAddressPanels();
      expect(panel.hidden).toBe(true);
    });
  }

  it("reveals the panel and leaves the textarea editable", () => {
    const { panel, textarea } = setup();
    expect(panel.hidden).toBe(false);
    expect(textarea.readOnly).toBe(false);
  });

  it("searching fills the select with a placeholder plus each address", async () => {
    using fetchStub = stubFetch(
      Response.json({ addresses: ["10 Downing Street", "11 Downing Street"] }),
    );
    const parts = setup();
    await searchForAddress(parts, "sw1a 2aa");
    expect(fetchStub.calls.map((call) => call.args)).toEqual([
      ["/address-lookup?search=sw1a%202aa", { credentials: "same-origin" }],
    ]);
    expect(
      Array.from(parts.select.options, (option) => [option.value, option.text]),
    ).toEqual([
      ["", "Select an address…"],
      ["10 Downing Street", "10 Downing Street"],
      ["11 Downing Street", "11 Downing Street"],
    ]);
    expect(parts.resultsLabel.hidden).toBe(false);
    expect(parts.status.hidden).toBe(true);
  });

  it("shows the searching message and busy button while the lookup is in flight", async () => {
    const hold = Promise.withResolvers<Response>();
    using fetchStub = stubFetch(() => hold.promise);
    const { findButton, searchInput, status } = setup();
    searchInput.value = "SW1A 2AA";

    findButton.click();

    expect(status.textContent).toBe("Searching…");
    expect(status.hidden).toBe(false);
    expect(findButton.disabled).toBe(true);
    expect(findButton.getAttribute("aria-busy")).toBe("true");

    findButton.click();
    expect(fetchStub.calls.length).toBe(1);
    hold.resolve(Response.json({ addresses: ["10 Downing Street"] }));
    await waitForAddressSearch(findButton);
    expect(findButton.disabled).toBe(false);
    expect(findButton.getAttribute("aria-busy")).toBeNull();
  });

  it("an error response that still carries addresses is an error", async () => {
    using _fetch = stubFetch(
      Response.json({ addresses: ["10 Downing Street"] }, { status: 500 }),
    );
    const parts = setup();
    await searchForAddress(parts);
    expect(parts.status.textContent).toBe("Lookup failed");
    expect(parts.select.options.length).toBe(0);
  });

  it("an empty search box never calls the endpoint", () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    const { findButton, searchInput } = setup();
    searchInput.value = "   ";

    findButton.click();

    expect(fetchStub.calls.length).toBe(0);
  });

  it("Enter in the search box searches instead of submitting the form", async () => {
    using _fetch = stubFetch(Response.json({ addresses: ["A"] }));
    const { findButton, searchInput, select } = setup();
    searchInput.value = "SW1A 2AA";
    const key = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    });
    searchInput.dispatchEvent(key);
    await waitForAddressSearch(findButton);
    expect(key.defaultPrevented).toBe(true);
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      "",
      "A",
    ]);
  });

  it("other keys in the search box are ignored", () => {
    using fetchStub = stubFetch(new Error("should not be called"));
    const { searchInput } = setup();
    searchInput.value = "SW1A 2AA";

    const key = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "a",
    });
    searchInput.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);

    expect(fetchStub.calls.length).toBe(0);
  });

  it("no matches shows the no-results message and keeps the select hidden", async () => {
    using _fetch = stubFetch(Response.json({ addresses: [] }));
    const parts = setup();
    await searchForAddress(parts, "ZZ99 9ZZ");
    expect(parts.status.textContent).toBe("No addresses found");
    expect(parts.status.hidden).toBe(false);
    expect(parts.resultsLabel.hidden).toBe(true);
  });

  /** Run a search with the current fetch stub and report what the status shows. */
  const searchStatus = async () => {
    const parts = setup();
    await searchForAddress(parts);
    return { hidden: parts.status.hidden, text: parts.status.textContent };
  };

  it("a server error shows the server's message", async () => {
    using _fetch = stubFetch(
      Response.json({ error: "Not a valid postcode" }, { status: 400 }),
    );
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Not a valid postcode",
    });
  });

  it("a 200 with no address list falls back to the panel's error copy", async () => {
    using _fetch = stubFetch(Response.json({}));
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Lookup failed",
    });
  });

  it("a malformed JSON response falls back to the panel's error copy", async () => {
    using _fetch = stubFetch(Response.json({ addresses: "not-an-array" }));
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Lookup failed",
    });
  });

  it("a network failure falls back to the panel's error copy", async () => {
    using _fetch = stubFetch(new Error("offline"));
    expect(await searchStatus()).toEqual({
      hidden: false,
      text: "Lookup failed",
    });
  });

  it("a panel missing a copy attribute falls back to empty text", async () => {
    using _fetch = stubFetch(Response.json({ addresses: [] }));
    const parts = setup();
    parts.panel.removeAttribute("data-no-results");
    await searchForAddress(parts);
    expect(parts.status.textContent).toBe("");
    expect(parts.status.hidden).toBe(true);
  });

  it("choosing an address replaces typed text, notifies the form and hides the results", async () => {
    const line = "10 Downing Street, LONDON";
    using _fetch = stubFetch(Response.json({ addresses: [line] }));
    const parts = setup();
    parts.textarea.value = "half-typed address";
    const inputs = spy((event: Event) =>
      event.target === parts.textarea ? parts.textarea.value : null,
    );
    parts.form.addEventListener("input", inputs);
    await searchForAddress(parts);
    chooseAddressLine(parts.select, line);
    expect(parts.textarea.value).toBe(line);
    expect(inputs.calls.map((call) => call.returned)).toEqual([line]);
    expect(parts.resultsLabel.hidden).toBe(true);
  });

  it("choosing the placeholder leaves the textarea alone", async () => {
    using _fetch = stubFetch(Response.json({ addresses: ["A"] }));
    const parts = setup();
    parts.textarea.value = "already chosen";
    await searchForAddress(parts);
    chooseAddressLine(parts.select, "");
    expect(parts.textarea.value).toBe("already chosen");
  });
});
