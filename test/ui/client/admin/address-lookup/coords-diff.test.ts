/**
 * The Logistics-tab extras on the address-lookup client: choosing a located
 * search result fills the lat/lng pin inputs (firing input events for the
 * map) and shows the differences notice when the chosen address changed.
 */

import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  addressDiffHtml,
  chooseAddressLine,
  searchForAddress,
  setupAddressForm,
} from "#test-utils/address-lookup-dom.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { createDomInstaller, requireElement } from "#test-utils/happy-dom.ts";

describe("address lookup fills the pin inputs", () => {
  const { installDom, cleanup } = createDomInstaller(["Event"]);
  afterEach(cleanup);

  const line = "10 Downing Street, LONDON";
  const located = {
    addresses: [line],
    matches: [{ lat: "51.503396", line, lng: "-0.127640" }],
  };

  const search = async (body: unknown, extras = "") => {
    using _fetch = stubFetch(Response.json(body));
    const parts = setupAddressForm(installDom, extras);
    await searchForAddress(parts);
    return parts;
  };

  const withPins = async (body: unknown) => {
    const { form, select } = await search(
      body,
      '<input name="lat" value="50.0"><input name="lng" value="1.0">',
    );
    return {
      form,
      lat: requireElement<HTMLInputElement>(form, 'input[name="lat"]'),
      lng: requireElement<HTMLInputElement>(form, 'input[name="lng"]'),
      select,
    };
  };

  it("choosing a located address fills lat/lng and fires input events", async () => {
    const { form, lat, lng, select } = await withPins(located);
    const pins = [lat, lng];
    const inputs = spy((event: Event) => {
      const pin = pins.find((input) => input === event.target);
      return pin ? `${pin.name}=${pin.value}` : null;
    });
    form.addEventListener("input", inputs);
    chooseAddressLine(select, line);
    expect(lat.value).toBe("51.503396");
    expect(lng.value).toBe("-0.127640");
    expect(
      inputs.calls
        .flatMap(({ returned }) => (returned ? [returned] : []))
        .toSorted(),
    ).toEqual(["lat=51.503396", "lng=-0.127640"]);
  });

  for (const [description, body] of [
    [
      "an unlocated address",
      { addresses: [line], matches: [{ lat: "", line, lng: "" }] },
    ],
    ["a response without matches", { addresses: [line] }],
  ] as const) {
    it(`${description} clears a previously saved pin`, async () => {
      const { lat, lng, select } = await withPins(body);
      chooseAddressLine(select, line);
      expect(lat.value).toBe("");
      expect(lng.value).toBe("");
    });
  }

  it("a page without pin inputs still fills the textarea", async () => {
    const { select, textarea } = await search(located);
    chooseAddressLine(select, line);
    expect(textarea.value).toBe(line);
  });

  it("choosing a changed address shows the differences notice", async () => {
    const { form, select, textarea } = await search(located, addressDiffHtml);
    textarea.value = "10 Downing Street";
    chooseAddressLine(select, line);
    const output = requireElement<HTMLOutputElement>(
      form,
      "[data-address-diff]",
    );
    expect(output.hidden).toBe(false);
    expect(
      Array.from(output.querySelectorAll("mark"), (mark) => mark.textContent),
    ).toEqual(["LONDON "]);
  });
});
